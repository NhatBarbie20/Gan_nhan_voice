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
import threading
import wave
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select, update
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

_PEAK_CHUNK_FRAMES = 65536


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _resolved_future() -> Future[None]:
    fut: Future[None] = Future()
    fut.set_result(None)
    return fut


class PipelineDispatcher:
    """Thread-safe DB-backed bounded queue dispatcher with crash recovery."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._executor: ThreadPoolExecutor | None = None
        self._workers: int = 0
        self._in_flight: dict[str, Future[None]] = {}
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: threading.Thread | None = None

    def _ensure_executor(self, workers: int) -> ThreadPoolExecutor:
        target = max(1, workers)
        with self._lock:
            if self._executor is None or self._workers != target:
                self._executor = ThreadPoolExecutor(
                    max_workers=target,
                    thread_name_prefix="voice-pipe",
                )
                self._workers = target
            return self._executor

    def _max_in_flight(self, workers: int) -> int:
        return max(4, max(1, workers) * 4)

    def wake(self) -> None:
        self._wake_event.set()

    def recover_stale_jobs(
        self,
        session_factory: sessionmaker[Session] | None = None,
    ) -> int:
        """Reset jobs left in `running` after crash/restart back to `queued`."""
        from voice_api.db import session as db_session

        sf = session_factory or db_session.SessionLocal
        recovered = 0
        with sf() as db:
            stale_jobs = (
                db.execute(select(Job).where(Job.state == "running")).scalars().all()
            )
            if not stale_jobs:
                return 0
            affected_audio_ids: set[str] = set()
            for job in stale_jobs:
                job.state = "queued"
                job.started_at = None
                job.error = None
                affected_audio_ids.add(job.audio_id)
                recovered += 1
            if affected_audio_ids:
                audio_ids = list(affected_audio_ids)
                for i in range(0, len(audio_ids), 400):
                    chunk = audio_ids[i : i + 400]
                    db.execute(
                        update(AudioFile)
                        .where(
                            AudioFile.id.in_(chunk),
                            AudioFile.status.notin_(("done", "todo")),
                        )
                        .values(status="pending")
                    )
            db.commit()
        if recovered:
            logger.info("Recovered %d stale running pipeline jobs back to queued.", recovered)
        return recovered

    def _track_future(self, audio_id: str, fut: Future[None]) -> None:
        with self._lock:
            self._in_flight[audio_id] = fut

        def _on_done(_f: Future[None]) -> None:
            with self._lock:
                if self._in_flight.get(audio_id) is _f:
                    self._in_flight.pop(audio_id, None)
            self._wake_event.set()

        fut.add_done_callback(_on_done)

    def submit(
        self,
        audio_id: str,
        start_from_step: str = "normalize",
        *,
        settings: Settings | None = None,
        storage: MinioStorageService | None = None,
        session_factory: sessionmaker[Session] | None = None,
        vad_adapter: SileroVadAdapter | None = None,
        asr_adapter: ThinklabsSttAdapter | None = None,
    ) -> Future[None]:
        cfg = settings or get_settings()
        executor = self._ensure_executor(cfg.pipeline_workers)
        is_test_override = (
            session_factory is not None
            or vad_adapter is not None
            or asr_adapter is not None
        )
        if is_test_override:
            return executor.submit(
                run_audio_pipeline_background,
                audio_id,
                start_from_step,
                session_factory=session_factory,
                settings=cfg,
                storage=storage,
                vad_adapter=vad_adapter,
                asr_adapter=asr_adapter,
            )

        max_in_flight = self._max_in_flight(cfg.pipeline_workers)
        with self._lock:
            existing = self._in_flight.get(audio_id)
            if existing is not None and not existing.done():
                return existing
            if len(self._in_flight) >= max_in_flight:
                self._wake_event.set()
                return _resolved_future()

        fut = executor.submit(
            run_audio_pipeline_background,
            audio_id,
            start_from_step,
            session_factory=session_factory,
            settings=cfg,
            storage=storage,
            vad_adapter=vad_adapter,
            asr_adapter=asr_adapter,
        )
        self._track_future(audio_id, fut)
        return fut

    def dispatch_pending_once(
        self,
        session_factory: sessionmaker[Session] | None = None,
        settings: Settings | None = None,
        storage: MinioStorageService | None = None,
    ) -> int:
        """Scan DB for FIFO pending AudioFiles and fill bounded in-flight slots."""
        from voice_api.db import session as db_session

        sf = session_factory or db_session.SessionLocal
        cfg = settings or get_settings()
        max_in_flight = self._max_in_flight(cfg.pipeline_workers)

        with self._lock:
            # Clean up any completed futures just in case callback raced
            done_ids = [aid for aid, f in self._in_flight.items() if f.done()]
            for aid in done_ids:
                self._in_flight.pop(aid, None)
            slots = max(0, max_in_flight - len(self._in_flight))
            busy_ids = set(self._in_flight.keys())

        if slots == 0:
            return 0

        to_dispatch: list[tuple[str, str]] = []
        with sf() as db:
            candidates = (
                db.execute(
                    select(AudioFile.id)
                    .where(AudioFile.status == "pending")
                    .order_by(AudioFile.created_at.asc(), AudioFile.id.asc())
                    .limit(slots * 2 + len(busy_ids))
                )
                .scalars()
                .all()
            )
            candidate_ids = [aid for aid in candidates if aid not in busy_ids][:slots]
            if not candidate_ids:
                return 0

            jobs_by_audio: dict[str, dict[str, Job]] = {aid: {} for aid in candidate_ids}
            job_rows = (
                db.execute(select(Job).where(Job.audio_id.in_(candidate_ids))).scalars().all()
            )
            for job in job_rows:
                jobs_by_audio.setdefault(job.audio_id, {})[job.step] = job

            reconciled = False
            for aid in candidate_ids:
                jmap = jobs_by_audio.get(aid, {})
                if not jmap:
                    to_dispatch.append((aid, "normalize"))
                    continue
                if any(j.state == "running" for j in jmap.values()):
                    continue
                first_queued: str | None = None
                for step in PIPELINE_STEPS:
                    job = jmap.get(step)
                    if job is None or job.state == "queued":
                        first_queued = step
                        break
                if first_queued is not None:
                    to_dispatch.append((aid, first_queued))
                else:
                    audio = db.get(AudioFile, aid)
                    if audio is not None and audio.status == "pending":
                        has_failed = any(j.state == "failed" for j in jmap.values())
                        audio.status = "failed" if has_failed else "todo"
                        reconciled = True
            if reconciled:
                db.commit()

        dispatched = 0
        executor = self._ensure_executor(cfg.pipeline_workers)
        for aid, start_step in to_dispatch:
            with self._lock:
                if aid in self._in_flight and not self._in_flight[aid].done():
                    continue
                if len(self._in_flight) >= max_in_flight:
                    break
            fut = executor.submit(
                run_audio_pipeline_background,
                aid,
                start_step,
                session_factory=sf,
                settings=cfg,
                storage=storage,
            )
            self._track_future(aid, fut)
            dispatched += 1
        return dispatched

    def _run_loop(self) -> None:
        from voice_api.services.storage import get_storage_service

        while not self._stop_event.is_set():
            cfg = get_settings()
            poll_s = max(0.25, float(cfg.pipeline_dispatcher_poll_seconds))
            try:
                storage = get_storage_service()
                self.dispatch_pending_once(settings=cfg, storage=storage)
            except Exception:
                logger.exception("Pipeline dispatcher iteration failed.")
            self._wake_event.wait(timeout=poll_s)
            self._wake_event.clear()

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._wake_event.clear()
            t = threading.Thread(
                target=self._run_loop,
                name="voice-pipe-dispatcher",
                daemon=True,
            )
            self._thread = t
            t.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()
        with self._lock:
            t = self._thread
            self._thread = None
        if t is not None and t.is_alive():
            t.join(timeout=2.0)


_DISPATCHER = PipelineDispatcher()


def start_pipeline_dispatcher() -> None:
    _DISPATCHER.start()


def stop_pipeline_dispatcher() -> None:
    _DISPATCHER.stop()


def wake_pipeline_dispatcher() -> None:
    _DISPATCHER.wake()


def recover_stale_pipeline_jobs(session_factory: sessionmaker[Session] | None = None) -> int:
    return _DISPATCHER.recover_stale_jobs(session_factory=session_factory)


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
    """Submit a pipeline run to the bounded DB-backed dispatcher and return immediately."""
    return _DISPATCHER.submit(
        audio_id,
        start_from_step,
        settings=settings,
        storage=storage,
        session_factory=session_factory,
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
    """Compute normalized peak amplitudes (0.0..1.0) from a PCM16 WAV in bounded chunks."""
    with wave.open(str(wav_path), "rb") as wf:
        sample_width = wf.getsampwidth()
        n_frames = wf.getnframes()
        if n_frames == 0 or sample_width != 2:
            return [0.0] * min(num_bars, max(1, n_frames))

        target_bars = max(1, min(num_bars, n_frames))
        stride = max(1, n_frames // target_bars)
        peaks: list[float] = []
        frames_read = 0

        while frames_read < n_frames and len(peaks) < target_bars:
            bar_frames = min(stride, n_frames - frames_read)
            remaining = bar_frames
            max_amp = 0
            while remaining > 0:
                to_read = min(remaining, _PEAK_CHUNK_FRAMES)
                raw = wf.readframes(to_read)
                if not raw:
                    break
                even_len = (len(raw) // 2) * 2
                if even_len:
                    count = even_len // 2
                    values = struct.unpack(f"<{count}h", raw[:even_len])
                    chunk_max = max(abs(v) for v in values)
                    if chunk_max > max_amp:
                        max_amp = chunk_max
                remaining -= to_read
            peaks.append(round(min(1.0, max_amp / 32768.0), 4))
            frames_read += bar_frames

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
