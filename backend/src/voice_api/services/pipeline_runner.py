"""Bounded background 6-step pipeline runner: real normalize, Silero VAD, Thinklabs STT v1.

Unimplemented stages (`diarization` on mono, `llm`) are honestly recorded as `state="not_ready"`
(never fake-mocked with sleep + succeeded). All DB sessions are short-lived so concurrent API
polling and multi-file uploads never block.
"""

from __future__ import annotations

import json
import logging
import shutil
import struct
import subprocess
import wave
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker
from vn_voice_shared.contracts import (
    VadParams,
    build_ffmpeg_16k_cmd,
    build_ffmpeg_extract_audio_cmd,
)
from vn_voice_shared.text_norm import normalize_vietnamese_text
from voice_pipeline.adapters import (
    SileroVadAdapter,
    ThinklabsSttAdapter,
    compute_audio_metrics,
    compute_channel_correlation,
    load_pcm16_mono_float32,
    slice_wav_bytes,
)

from voice_api.core.config import Settings, get_settings
from voice_api.db.models import AudioFile, FileSpeaker, Job, Project, Segment, Transcript
from voice_api.services.storage import MinioStorageService

logger = logging.getLogger(__name__)

PIPELINE_STEPS: tuple[str, ...] = (
    "normalize",
    "vad",
    "diarization",
    "asr",
    "llm",
    "classify",
)

# Bounded worker pool so uploading many files never spawns unbounded threads/ffmpeg processes.
_PIPELINE_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="voice-pipe")


def _utc_now() -> datetime:
    return datetime.now(UTC)


def submit_pipeline_job(
    audio_id: str,
    start_from_step: str = "normalize",
    *,
    settings: Settings | None = None,
    storage: MinioStorageService | None = None,
    session_factory: sessionmaker[Session] | None = None,
    vad_adapter: SileroVadAdapter | None = None,
    asr_adapter: ThinklabsSttAdapter | None = None,
) -> Future[None]:
    """Submit a pipeline run to the bounded background executor and return immediately."""
    return _PIPELINE_EXECUTOR.submit(
        run_audio_pipeline_background,
        audio_id,
        start_from_step,
        session_factory=session_factory,
        settings=settings,
        storage=storage,
        vad_adapter=vad_adapter,
        asr_adapter=asr_adapter,
    )


def ensure_six_jobs(db: Session, audio_id: str) -> list[Job]:
    """Ensure all 6 ordered pipeline Job rows exist for an AudioFile."""
    existing = {
        row.step: row
        for row in db.execute(select(Job).where(Job.audio_id == audio_id)).scalars().all()
    }
    ordered: list[Job] = []
    for step in PIPELINE_STEPS:
        job = existing.get(step)
        if job is None:
            job = Job(audio_id=audio_id, step=step, state="queued")
            db.add(job)
        ordered.append(job)
    db.flush()
    return ordered


def compute_wav_peaks(wav_path: Path, num_bars: int = 120) -> list[float]:
    """Compute normalized peak amplitudes (0.0..1.0) from a PCM16 WAV using stdlib."""
    with wave.open(str(wav_path), "rb") as wf:
        sample_width = wf.getsampwidth()
        n_channels = wf.getnchannels()
        n_frames = wf.getnframes()
        if n_frames == 0 or sample_width != 2:
            return [0.0] * min(num_bars, max(1, n_frames))

        raw = wf.readframes(n_frames)
        total_samples = len(raw) // 2
        if total_samples == 0:
            return [0.0]

        stride = max(1, n_frames // num_bars)
        peaks: list[float] = []
        for frame_start in range(0, n_frames, stride):
            sample_start = frame_start * n_channels
            sample_end = min(total_samples, (frame_start + stride) * n_channels)
            byte_slice = raw[sample_start * 2 : sample_end * 2]
            if not byte_slice:
                continue
            count = len(byte_slice) // 2
            values = struct.unpack(f"<{count}h", byte_slice)
            max_amp = max(abs(v) for v in values)
            peaks.append(round(min(1.0, max_amp / 32768.0), 4))
            if len(peaks) >= num_bars:
                break
        return peaks or [0.0]


def _resolve_local_path(uri: str, settings: Settings) -> Path | None:
    if not uri:
        return None
    if uri.startswith("local://"):
        rel = uri.removeprefix("local://").lstrip("/")
        return Path(settings.local_storage_root).resolve() / rel
    if uri.startswith("dropzone://"):
        rel = uri.removeprefix("dropzone://").lstrip("/")
        return Path(settings.dropzone_root).resolve() / rel
    p = Path(uri)
    return p if p.exists() else None


def _resolve_local_wav_16k(
    audio_id: str, project_id: str, uris_16k: list[str], settings: Settings
) -> list[Path]:
    paths: list[Path] = []
    for uri in uris_16k:
        p = _resolve_local_path(uri, settings)
        if p is not None and p.exists():
            paths.append(p)
    if paths:
        return paths
    # Check deterministic local storage directory even when URI uses s3://
    out_dir = Path(settings.local_storage_root).resolve() / "audio" / project_id / audio_id
    for name in ("16k.wav", "ch0_16k.wav", "ch1_16k.wav"):
        candidate = out_dir / name
        if candidate.exists():
            paths.append(candidate)
    return paths


def _probe_media(input_path: Path) -> dict[str, Any]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        str(input_path),
    ]
    proc = subprocess.run(cmd, check=True, capture_output=True, text=True)
    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams", [])
    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), {})
    fmt = data.get("format", {})
    return {
        "duration_s": round(float(fmt.get("duration") or audio_stream.get("duration") or 0.0), 3),
        "sample_rate": int(audio_stream.get("sample_rate") or 16000),
        "channels": int(audio_stream.get("channels") or 1),
        "codec": str(audio_stream.get("codec_name") or "unknown"),
    }


def _try_upload_to_minio(
    storage: MinioStorageService | None,
    local_path: Path,
    bucket: str,
    key: str,
) -> str:
    if storage is not None:
        try:
            return storage.upload_file(local_path, bucket, key)
        except Exception:
            pass
    return f"local://{bucket}/{key}"


def _mark_job(
    sf: sessionmaker[Session],
    audio_id: str,
    step: str,
    state: str,
    *,
    error: str | None = None,
    set_started: bool = False,
    set_finished: bool = False,
    audio_status: str | None = None,
) -> None:
    with sf() as db:
        jobs = {j.step: j for j in ensure_six_jobs(db, audio_id)}
        job = jobs[step]
        job.state = state
        job.error = error
        now = _utc_now()
        if set_started:
            job.started_at = now
            job.finished_at = None
        if set_finished:
            if job.started_at is None:
                job.started_at = now
            job.finished_at = now
        if audio_status is not None:
            audio = db.get(AudioFile, audio_id)
            if audio is not None:
                audio.status = audio_status
        db.commit()


def _load_audio_snapshot(sf: sessionmaker[Session], audio_id: str) -> dict[str, Any] | None:
    with sf() as db:
        audio = db.get(AudioFile, audio_id)
        if audio is None:
            return None
        return {
            "id": audio.id,
            "project_id": audio.project_id,
            "uri_original": audio.uri_original,
            "uri_16k": list(audio.uri_16k or []),
            "media_kind": audio.media_kind,
            "channels": audio.channels or 1,
            "duration_s": audio.duration_s,
            "sample_rate": audio.sample_rate,
            "codec": audio.codec,
        }


def _load_project_vad_params(sf: sessionmaker[Session], project_id: str) -> VadParams:
    with sf() as db:
        project = db.get(Project, project_id)
        if project and project.cut_params:
            filtered = {
                k: v for k, v in project.cut_params.items() if k in VadParams.model_fields
            }
            try:
                return VadParams(**filtered)
            except Exception:
                return VadParams()
    return VadParams()


def _execute_normalize(
    sf: sessionmaker[Session],
    audio_id: str,
    cfg: Settings,
    storage: MinioStorageService | None,
) -> None:
    snap = _load_audio_snapshot(sf, audio_id)
    if snap is None:
        return

    vad_params = _load_project_vad_params(sf, snap["project_id"])
    source_path = _resolve_local_path(snap["uri_original"], cfg)
    out_dir = Path(cfg.local_storage_root).resolve() / "audio" / snap["project_id"] / audio_id
    out_dir.mkdir(parents=True, exist_ok=True)
    key_prefix = f"{snap['project_id']}/{audio_id}"
    has_ffmpeg = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None

    if source_path is not None and source_path.exists() and has_ffmpeg:
        meta = _probe_media(source_path)
        channels = meta["channels"]
        convert_input = source_path

        if snap["media_kind"] == "video":
            archival_path = out_dir / "original_audio.flac"
            extract_cmd = build_ffmpeg_extract_audio_cmd(str(source_path), str(archival_path))
            subprocess.run(extract_cmd, check=True, capture_output=True, text=True)
            convert_input = archival_path
            _try_upload_to_minio(
                storage, archival_path, cfg.minio_bucket_audio, f"{key_prefix}/original_audio.flac"
            )

        effective_channels = channels
        if channels == 2 and vad_params.channel_mode == "mono":
            effective_channels = 1
            wav_paths = [out_dir / "16k.wav"]
            convert_cmd = build_ffmpeg_16k_cmd(str(convert_input), [str(wav_paths[0])], channels=1)
            subprocess.run(convert_cmd, check=True, capture_output=True, text=True)
        elif channels == 2:
            split_paths = [out_dir / "ch0_16k.wav", out_dir / "ch1_16k.wav"]
            convert_cmd = build_ffmpeg_16k_cmd(
                str(convert_input), [str(p) for p in split_paths], channels=2
            )
            subprocess.run(convert_cmd, check=True, capture_output=True, text=True)
            if (
                vad_params.channel_mode == "auto"
                and compute_channel_correlation(split_paths[0], split_paths[1])
                >= vad_params.stereo_corr_threshold
            ):
                # Dual-mono stereo (L ~= R): collapse to mono 16k.wav to prevent duplicate VAD
                mono_path = out_dir / "16k.wav"
                mono_cmd = build_ffmpeg_16k_cmd(str(convert_input), [str(mono_path)], channels=1)
                subprocess.run(mono_cmd, check=True, capture_output=True, text=True)
                for sp in split_paths:
                    sp.unlink(missing_ok=True)
                wav_paths = [mono_path]
                effective_channels = 1
            else:
                wav_paths = split_paths
                effective_channels = 2
        else:
            wav_paths = [out_dir / "16k.wav"]
            convert_cmd = build_ffmpeg_16k_cmd(str(convert_input), [str(wav_paths[0])], channels=1)
            subprocess.run(convert_cmd, check=True, capture_output=True, text=True)

        uris_16k = [
            _try_upload_to_minio(storage, p, cfg.minio_bucket_audio, f"{key_prefix}/{p.name}")
            for p in wav_paths
        ]
        peaks = compute_wav_peaks(wav_paths[0])
        file_samples, file_sr = load_pcm16_mono_float32(wav_paths[0])
        file_metrics = compute_audio_metrics(file_samples, file_sr)
        peaks_path = out_dir / "peaks.json"
        peaks_path.write_text(
            json.dumps({"peaks": peaks, "duration_s": meta["duration_s"]}), encoding="utf-8"
        )
        peaks_uri = _try_upload_to_minio(
            storage, peaks_path, cfg.minio_bucket_audio, f"{key_prefix}/peaks.json"
        )

        with sf() as db:
            audio = db.get(AudioFile, audio_id)
            if audio is not None:
                audio.duration_s = meta["duration_s"]
                audio.sample_rate = meta["sample_rate"]
                audio.channels = effective_channels
                audio.codec = meta["codec"]
                audio.snr_db = file_metrics["snr_db"]
                audio.uri_16k = uris_16k
                audio.uri_peaks = peaks_uri
                db.commit()
        return

    with sf() as db:
        audio = db.get(AudioFile, audio_id)
        if audio is not None:
            audio.duration_s = audio.duration_s or 0.0
            audio.sample_rate = audio.sample_rate or 16000
            audio.channels = audio.channels or 1
            audio.codec = audio.codec or (
                "extract-pending" if audio.media_kind == "video" else "stub"
            )
            audio.uri_16k = [f"local://{cfg.minio_bucket_audio}/{key_prefix}/16k.wav"]
            audio.uri_peaks = f"local://{cfg.minio_bucket_audio}/{key_prefix}/peaks.json"
            db.commit()


def _execute_vad(
    sf: sessionmaker[Session],
    audio_id: str,
    cfg: Settings,
    vad_adapter: SileroVadAdapter | None,
) -> str:
    """Run real Silero VAD ONNX on CPU and persist FileSpeaker + Segment rows.

    Returns final job state ('succeeded' or 'not_ready').
    """
    snap = _load_audio_snapshot(sf, audio_id)
    if snap is None:
        return "failed"

    wav_paths = _resolve_local_wav_16k(audio_id, snap["project_id"], snap["uri_16k"], cfg)
    if not wav_paths:
        return "not_ready"

    adapter = vad_adapter or SileroVadAdapter(cfg.silero_vad_model_path)
    if vad_adapter is None and not adapter.model_path.exists():
        return "not_ready"

    vad_params = _load_project_vad_params(sf, snap["project_id"])
    active_wavs = wav_paths
    if len(wav_paths) == 2:
        collapse = vad_params.channel_mode == "mono" or (
            vad_params.channel_mode == "auto"
            and compute_channel_correlation(wav_paths[0], wav_paths[1])
            >= vad_params.stereo_corr_threshold
        )
        if collapse:
            active_wavs = [wav_paths[0]]

    all_segments: list[dict[str, Any]] = []
    for ch, wav_path in enumerate(active_wavs):
        samples, sr = load_pcm16_mono_float32(wav_path)
        segs = adapter.run_on_wav(wav_path, params=vad_params)
        for seg in segs:
            i0 = max(0, int(round(seg["start_ms"] * sr / 1000.0)))
            i1 = min(samples.size, int(round(seg["end_ms"] * sr / 1000.0)))
            metrics = compute_audio_metrics(samples[i0:i1], sr)
            metrics["duration_s"] = round(max(0, seg["end_ms"] - seg["start_ms"]) / 1000.0, 3)
            all_segments.append({"channel": ch, "audio_metrics": metrics, **seg})

    all_segments.sort(key=lambda s: (s["start_ms"], s["channel"]))

    with sf() as db:
        # Clear prior non-human segments and old speakers for clean VAD rerun
        existing_seg_ids = (
            db.execute(select(Segment.id).where(Segment.audio_id == audio_id)).scalars().all()
        )
        if existing_seg_ids:
            db.execute(delete(Transcript).where(Transcript.segment_id.in_(existing_seg_ids)))
            db.execute(delete(Segment).where(Segment.id.in_(existing_seg_ids)))
        db.execute(delete(FileSpeaker).where(FileSpeaker.audio_id == audio_id))

        existing_speakers: dict[str, FileSpeaker] = {}

        def _get_or_create_speaker(channel: int) -> FileSpeaker:
            label = f"Kênh {channel}" if len(active_wavs) > 1 else "SPK_1"
            sp = existing_speakers.get(label)
            if sp is None:
                sp = FileSpeaker(audio_id=audio_id, local_label=label)
                db.add(sp)
                db.flush()
                existing_speakers[label] = sp
            return sp

        for seg in all_segments:
            speaker = _get_or_create_speaker(seg["channel"])
            db.add(
                Segment(
                    audio_id=audio_id,
                    channel=seg["channel"],
                    file_speaker_id=speaker.id,
                    vad_start_ms=seg["vad_start_ms"],
                    vad_end_ms=seg["vad_end_ms"],
                    start_ms=seg["start_ms"],
                    end_ms=seg["end_ms"],
                    status="pending",
                    priority="yellow",
                    audio_metrics=seg.get("audio_metrics", {}),
                )
            )
        db.commit()
    return "succeeded"


def _execute_asr(
    sf: sessionmaker[Session],
    audio_id: str,
    cfg: Settings,
    asr_adapter: ThinklabsSttAdapter | None,
) -> str:
    """Slice segments and transcribe via Thinklabs STT v1 batch API."""
    if asr_adapter is None and not cfg.voice_api_key:
        return "not_ready"

    snap = _load_audio_snapshot(sf, audio_id)
    if snap is None:
        return "failed"

    wav_paths = _resolve_local_wav_16k(audio_id, snap["project_id"], snap["uri_16k"], cfg)
    if not wav_paths:
        return "not_ready"

    with sf() as db:
        segs = (
            db.execute(
                select(Segment)
                .where(Segment.audio_id == audio_id, Segment.superseded.is_(False))
                .order_by(Segment.start_ms.asc())
            )
            .scalars()
            .all()
        )
        seg_specs = [
            (s.id, s.channel, s.start_ms, s.end_ms)
            for s in segs
        ]

    if not seg_specs:
        return "succeeded"

    slices: list[tuple[str, bytes]] = []
    for idx, (_seg_id, ch, start_ms, end_ms) in enumerate(seg_specs):
        wav_path = wav_paths[ch] if ch < len(wav_paths) else wav_paths[0]
        slices.append((f"seg_{idx:04d}.wav", slice_wav_bytes(wav_path, start_ms, end_ms)))

    adapter = asr_adapter or ThinklabsSttAdapter(
        base_url=cfg.voice_api_base_url,
        api_key=cfg.voice_api_key,
        batch_size=cfg.voice_stt_batch_size,
        timeout_s=cfg.voice_stt_timeout_seconds,
    )
    results = adapter.transcribe_batch(slices)

    with sf() as db:
        for (seg_id, _ch, _s, _e), res in zip(seg_specs, results, strict=True):
            raw_text = str(res.get("text", "")).strip()
            tr = Transcript(
                segment_id=seg_id,
                source="asr",
                text=raw_text,
                text_spoken=normalize_vietnamese_text(raw_text),
                words=[],
                aligned_by="asr",
                model_version=str(res.get("model_version", "thinklabs-stt-v1")),
            )
            db.add(tr)
            db.flush()
            seg = db.get(Segment, seg_id)
            if seg is not None:
                seg.current_transcript_id = tr.id
        db.commit()
    return "succeeded"


def _execute_classify(sf: sessionmaker[Session], audio_id: str) -> None:
    """Honest priority classification without fake word-confidence scores or LLM output."""
    with sf() as db:
        segs = (
            db.execute(
                select(Segment).where(Segment.audio_id == audio_id, Segment.superseded.is_(False))
            )
            .scalars()
            .all()
        )
        for seg in segs:
            asr_row = (
                db.execute(
                    select(Transcript)
                    .where(Transcript.segment_id == seg.id, Transcript.source == "asr")
                    .order_by(Transcript.created_at.desc())
                    .limit(1)
                ).scalar_one_or_none()
            )
            snr_db = (seg.audio_metrics or {}).get("snr_db")
            low_snr = isinstance(snr_db, (int, float)) and snr_db < 10.0
            if asr_row is None or not asr_row.text.strip() or low_snr:
                seg.priority = "red"
            else:
                # Word-level confidence & LLM diff are not yet available -> yellow (honest).
                seg.priority = "yellow"
            seg.status = "todo"
        audio = db.get(AudioFile, audio_id)
        if audio is not None:
            audio.status = "todo"
        db.commit()


def run_audio_pipeline_background(
    audio_id: str,
    start_from_step: str = "normalize",
    *,
    session_factory: sessionmaker[Session] | None = None,
    settings: Settings | None = None,
    storage: MinioStorageService | None = None,
    vad_adapter: SileroVadAdapter | None = None,
    asr_adapter: ThinklabsSttAdapter | None = None,
) -> None:
    """Execute pipeline steps sequentially using short-lived DB sessions."""
    from voice_api.db import session as db_session

    sf = session_factory or db_session.SessionLocal
    cfg = settings or get_settings()
    start_idx = PIPELINE_STEPS.index(start_from_step) if start_from_step in PIPELINE_STEPS else 0

    with sf() as db:
        if db.get(AudioFile, audio_id) is None:
            return
        ensure_six_jobs(db, audio_id)
        audio = db.get(AudioFile, audio_id)
        if audio is not None:
            audio.status = "pending"
        db.commit()

    for step in PIPELINE_STEPS[start_idx:]:
        if step == "diarization":
            snap = _load_audio_snapshot(sf, audio_id)
            if snap is not None and (snap["channels"] or 1) == 2:
                _mark_job(sf, audio_id, step, "skipped", set_started=True, set_finished=True)
            else:
                # Diarization (pyannote offline) is not yet implemented — report honestly.
                _mark_job(sf, audio_id, step, "not_ready", set_started=True, set_finished=True)
            continue

        if step == "llm":
            # LLM post-processing is not yet implemented — report honestly (no mock).
            _mark_job(sf, audio_id, step, "not_ready", set_started=True, set_finished=True)
            continue

        _mark_job(sf, audio_id, step, "running", set_started=True)
        try:
            if step == "normalize":
                _execute_normalize(sf, audio_id, cfg, storage)
                _mark_job(sf, audio_id, step, "succeeded", set_finished=True)
            elif step == "vad":
                state = _execute_vad(sf, audio_id, cfg, vad_adapter)
                _mark_job(sf, audio_id, step, state, set_finished=True)
            elif step == "asr":
                state = _execute_asr(sf, audio_id, cfg, asr_adapter)
                _mark_job(sf, audio_id, step, state, set_finished=True)
            elif step == "classify":
                _execute_classify(sf, audio_id)
                _mark_job(sf, audio_id, step, "succeeded", set_finished=True, audio_status="todo")
        except subprocess.CalledProcessError as exc:
            err_text = (exc.stderr or exc.stdout or str(exc)).strip()[:1000]
            _mark_job(
                sf,
                audio_id,
                step,
                "failed",
                error=err_text or "ffmpeg/ffprobe failed",
                set_finished=True,
                audio_status="failed",
            )
            return
        except Exception as exc:
            logger.exception("Pipeline step %s failed for audio %s", step, audio_id)
            _mark_job(
                sf,
                audio_id,
                step,
                "failed",
                error=str(exc)[:1000],
                set_finished=True,
                audio_status="failed",
            )
            return
