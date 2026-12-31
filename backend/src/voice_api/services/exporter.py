"""Multi-task ML dataset snapshot exporter (STT, TTS, RTTM+UEM, ASR Eval, LLM Correction).

Enforces v3 safety invariants:
- Split train/val/test strictly by `audio_file` (never by segment) using deterministic SHA-256.
- Exclude tag `"thông tin cá nhân"` (PII) by default.
- For TTS export: prefer high-res original/lossless FLAC sliced tightly to
  `vad_start_ms..vad_end_ms` and exclude overlap / `"không dùng TTS"` / `"có nhạc"` segments.
- Persist immutable snapshot `manifest.json` in both the ZIP archive and `exports.manifest`.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import shutil
import subprocess
import tempfile
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from vn_voice_shared.text_norm import compute_wer, normalize_vietnamese_text
from voice_pipeline.adapters import slice_wav_bytes

from voice_api.core.config import Settings
from voice_api.core.security import create_resource_token
from voice_api.db.base import UtcDatetime, generate_id, utc_now
from voice_api.db.models import (
    AsrJudgement,
    AudioFile,
    AuditLog,
    ExportJob,
    FileSpeaker,
    Project,
    Segment,
    Transcript,
)
from voice_api.services.ingest import ProjectNotFoundError
from voice_api.services.pipeline_runner import _resolve_local_path, _resolve_local_wav_16k

ExportFormat = Literal["master", "stt", "tts", "rttm", "asr_eval", "llm_correction"]


def _to_export_upper(text: str | None) -> str:
    """Keep exported written transcripts UPPERCASE per Thinklabs STT v1 convention."""
    return (text or "").strip().upper()


class ExportNotFoundError(LookupError):
    """Raised when the requested export snapshot does not exist."""


class CreateExportRequest(BaseModel):
    project_id: str = "proj_01"
    format: ExportFormat = "master"
    include_statuses: list[str] = Field(default_factory=lambda: ["approved", "accepted"])
    include_editing_judged: bool = True
    exclude_tags: list[str] = Field(default_factory=lambda: ["thông tin cá nhân"])
    split_by_file: bool = False
    split_seed: int = 42
    separate_synthetic: bool = False
    min_snr_db: float | None = None
    include_audio_clips: bool = False


class ExportJobResponse(BaseModel):
    id: str
    project_id: str
    format: str
    schema_version: int
    uri: str | None = None
    download_url: str
    filter: dict[str, Any] = Field(default_factory=dict)
    manifest: dict[str, Any] = Field(default_factory=dict)
    created_at: UtcDatetime | None = None


def _assign_file_split(audio_id: str, seed: int) -> Literal["train", "val", "test"]:
    digest = hashlib.sha256(f"{seed}:{audio_id}".encode()).digest()
    bucket = int.from_bytes(digest[:4], "big") % 100
    if bucket < 80:
        return "train"
    if bucket < 90:
        return "val"
    return "test"


def _resolve_stt_uri(audio: AudioFile, channel: int) -> str:
    uris = list(audio.uri_16k or [])
    if uris:
        return uris[channel] if channel < len(uris) else uris[0]
    return audio.uri_original


def _resolve_tts_uri(audio: AudioFile) -> str:
    if audio.media_kind == "video" and audio.uri_16k:
        base_prefix = audio.uri_16k[0].rsplit("/", 1)[0]
        return f"{base_prefix}/original_audio.flac"
    return audio.uri_original


def _extract_metrics(seg: Segment) -> tuple[Any, Any, Any, Any]:
    m = seg.audio_metrics or {}
    return (
        m.get("snr_db"),
        m.get("rms_dbfs"),
        m.get("peak_dbfs"),
        m.get("clipping_ratio"),
    )


def _fmt_csv_val(val: Any) -> Any:
    return "" if val is None else val


def _slice_highres_clip_bytes(
    audio: AudioFile,
    start_ms: int,
    end_ms: int,
    fallback_wav: Path | None,
    settings: Settings,
) -> tuple[bytes | None, int | None]:
    """Slice high-res original/archival FLAC via ffmpeg for TTS; fall back to 16 kHz WAV."""
    out_dir = (
        Path(settings.local_storage_root).resolve() / "audio" / audio.project_id / audio.id
    )
    archival_flac = out_dir / "original_audio.flac"
    source_path: Path | None = None
    if archival_flac.exists():
        source_path = archival_flac
    else:
        cand = _resolve_local_path(audio.uri_original, settings)
        if cand is not None and cand.exists():
            source_path = cand

    if source_path is not None and shutil.which("ffmpeg") is not None and end_ms > start_ms:
        try:
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                tmp_path = Path(tmp.name)
            try:
                cmd = [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{start_ms / 1000.0:.3f}",
                    "-to",
                    f"{end_ms / 1000.0:.3f}",
                    "-i",
                    str(source_path),
                    "-vn",
                    "-c:a",
                    "pcm_s16le",
                    str(tmp_path),
                ]
                subprocess.run(cmd, check=True, capture_output=True)
                data = tmp_path.read_bytes()
                if data:
                    return data, audio.sample_rate
            finally:
                tmp_path.unlink(missing_ok=True)
        except Exception:
            pass

    if fallback_wav is not None and fallback_wav.exists() and end_ms > start_ms:
        try:
            return slice_wav_bytes(fallback_wav, start_ms, end_ms), 16000
        except Exception:
            return None, None
    return None, None


class ExportService:
    def __init__(self, db: Session, settings: Settings) -> None:
        self.db = db
        self.settings = settings

    def _to_response(self, row: ExportJob, user_id: str | None = None) -> ExportJobResponse:
        qs = ""
        if user_id:
            tok = create_resource_token(user_id, f"export:{row.id}", self.settings)
            qs = f"?token={tok}"
        return ExportJobResponse(
            id=row.id,
            project_id=row.project_id,
            format=row.format,
            schema_version=row.schema_version,
            uri=row.uri,
            download_url=f"{self.settings.api_prefix}/exports/{row.id}/download{qs}",
            filter=dict(row.filter or {}),
            manifest=dict(row.manifest or {}),
            created_at=row.created_at,
        )

    def create_export(
        self,
        req: CreateExportRequest,
        actor_id: str | None = None,
    ) -> ExportJobResponse:
        project = self.db.get(Project, req.project_id)
        if project is None:
            raise ProjectNotFoundError(f"Project not found: {req.project_id}")

        audios = (
            self.db.execute(
                select(AudioFile)
                .where(AudioFile.project_id == req.project_id)
                .order_by(AudioFile.created_at.asc())
            )
            .scalars()
            .all()
        )
        audio_map = {a.id: a for a in audios}
        audio_ids = list(audio_map.keys())

        segs: list[Segment] = []
        speakers: dict[str, FileSpeaker] = {}
        asr_trs: dict[str, Transcript] = {}
        cur_trs: dict[str, Transcript] = {}
        latest_judgement: dict[str, AsrJudgement] = {}

        if audio_ids:
            segs = (
                self.db.execute(
                    select(Segment)
                    .where(Segment.audio_id.in_(audio_ids), Segment.superseded.is_(False))
                    .order_by(Segment.audio_id.asc(), Segment.start_ms.asc())
                )
                .scalars()
                .all()
            )
            speakers = {
                sp.id: sp
                for sp in self.db.execute(
                    select(FileSpeaker).where(FileSpeaker.audio_id.in_(audio_ids))
                )
                .scalars()
                .all()
            }

        seg_ids = [s.id for s in segs]
        if seg_ids:
            trs = (
                self.db.execute(
                    select(Transcript)
                    .where(Transcript.segment_id.in_(seg_ids))
                    .order_by(Transcript.created_at.desc())
                )
                .scalars()
                .all()
            )
            for tr in trs:
                if tr.source == "asr" and tr.segment_id not in asr_trs:
                    asr_trs[tr.segment_id] = tr
                cur_trs[tr.id] = tr

            judgements = (
                self.db.execute(
                    select(AsrJudgement)
                    .where(AsrJudgement.segment_id.in_(seg_ids))
                    .order_by(AsrJudgement.created_at.desc())
                )
                .scalars()
                .all()
            )
            for j in judgements:
                latest_judgement.setdefault(j.segment_id, j)

        exclude_tag_set = set(req.exclude_tags)
        if req.format == "tts":
            exclude_tag_set.update({"không dùng TTS", "có nhạc"})

        include_status_set = set(req.include_statuses)
        eligible: list[Segment] = []
        discarded_for_uem: list[Segment] = []
        excluded_pii_count = 0
        excluded_snr_count = 0

        for seg in segs:
            tags = set(seg.tags or [])
            if seg.status == "discarded":
                discarded_for_uem.append(seg)
                continue

            status_ok = seg.status in include_status_set or (
                req.include_editing_judged
                and seg.status == "editing"
                and seg.id in latest_judgement
            )
            if not status_ok:
                continue

            if "thông tin cá nhân" in exclude_tag_set and "thông tin cá nhân" in tags:
                excluded_pii_count += 1
                continue
            if exclude_tag_set & tags:
                continue
            if req.format == "tts" and seg.overlap:
                continue

            snr_val = (seg.audio_metrics or {}).get("snr_db")
            if req.min_snr_db is not None and (
                not isinstance(snr_val, (int, float)) or snr_val < req.min_snr_db
            ):
                excluded_snr_count += 1
                continue

            eligible.append(seg)

        export_id = generate_id()
        out_dir = (
            Path(self.settings.local_storage_root).resolve()
            / "exports"
            / req.project_id
            / export_id
        )
        out_dir.mkdir(parents=True, exist_ok=True)
        zip_path = out_dir / f"export_{req.format}.zip"

        split_counts: Counter[str] = Counter()
        included_audio_ids: set[str] = set()
        speaker_ids: set[str] = set()
        total_duration_s = 0.0
        wav_cache: dict[str, Path | None] = {}

        def _get_wav16k(audio: AudioFile) -> Path | None:
            if audio.id not in wav_cache:
                paths = _resolve_local_wav_16k(
                    audio.id, audio.project_id, list(audio.uri_16k or []), self.settings
                )
                wav_cache[audio.id] = paths[0] if paths else None
            return wav_cache[audio.id]

        with zipfile.ZipFile(zip_path, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            if req.format == "master":
                csv_buf = io.StringIO()
                csv_cols = [
                    "audio_filepath",
                    "audio_original_filepath",
                    "start",
                    "end",
                    "audio_id",
                    "audio_name",
                    "segment_id",
                    "channel",
                    "speaker_id",
                    "role",
                    "asr_text",
                    "corrected_text",
                    "fixed",
                    "verdict",
                    "error_types",
                    "wer_vs_final",
                    "model_version",
                    "sample_rate",
                    "language",
                    "domain",
                    "snr_db",
                    "rms_dbfs",
                    "peak_dbfs",
                    "clipping_ratio",
                    "overlap",
                    "tags",
                    "synthetic",
                    "status",
                    *(["split"] if req.split_by_file else []),
                    "content_hash",
                ]
                writer = csv.writer(csv_buf)
                writer.writerow(csv_cols)
                jsonl_lines: list[str] = []
                rttm_lines: list[str] = []
                uem_audio_ids: set[str] = set()

                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    asr_tr = asr_trs.get(seg.id)
                    cur_tr = cur_trs.get(seg.current_transcript_id or "") or asr_tr
                    judgement = latest_judgement.get(seg.id)

                    asr_text = _to_export_upper(asr_tr.text if asr_tr else "")
                    current_text = _to_export_upper(cur_tr.text if cur_tr else "")
                    corrected_text = current_text if current_text else asr_text
                    fixed = "yes" if corrected_text != asr_text else "no"
                    start_s = round(seg.start_ms / 1000.0, 3)
                    end_s = round(seg.end_ms / 1000.0, 3)
                    dur_s = round(max(0, seg.end_ms - seg.start_ms) / 1000.0, 3)
                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    role = sp.role if sp else None
                    err_types = list(judgement.error_types or []) if judgement else []
                    wer_val = (
                        judgement.wer_vs_final
                        if judgement and judgement.wer_vs_final is not None
                        else round(compute_wer(asr_text, corrected_text), 4)
                    )
                    model_ver = asr_tr.model_version if asr_tr else None
                    sample_rate = 16000 if audio.uri_16k else audio.sample_rate
                    snr_db, rms_dbfs, peak_dbfs, clipping_ratio = _extract_metrics(seg)
                    tag_list = list(seg.tags or [])
                    audio_ref = _resolve_stt_uri(audio, seg.channel)
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )

                    rec: dict[str, Any] = {
                        "audio_filepath": audio_ref,
                        "audio_original_filepath": audio.uri_original,
                        "start": start_s,
                        "end": end_s,
                        "audio_id": audio.id,
                        "audio_name": audio.name,
                        "segment_id": seg.id,
                        "channel": seg.channel,
                        "speaker_id": spk,
                        "role": role,
                        "asr_text": asr_text,
                        "corrected_text": corrected_text,
                        "fixed": fixed,
                        "verdict": judgement.verdict if judgement else None,
                        "error_types": err_types,
                        "wer_vs_final": wer_val,
                        "model_version": model_ver,
                        "sample_rate": sample_rate,
                        "language": audio.language,
                        "domain": audio.domain,
                        "snr_db": snr_db,
                        "rms_dbfs": rms_dbfs,
                        "peak_dbfs": peak_dbfs,
                        "clipping_ratio": clipping_ratio,
                        "overlap": bool(seg.overlap),
                        "tags": tag_list,
                        "synthetic": bool(audio.synthetic),
                        "status": seg.status,
                        **({"split": split} if req.split_by_file else {}),
                        "content_hash": audio.content_hash,
                    }
                    jsonl_lines.append(json.dumps(rec, ensure_ascii=False))
                    writer.writerow(
                        [
                            audio_ref,
                            audio.uri_original,
                            start_s,
                            end_s,
                            audio.id,
                            audio.name,
                            seg.id,
                            seg.channel,
                            spk,
                            _fmt_csv_val(role),
                            asr_text,
                            corrected_text,
                            fixed,
                            _fmt_csv_val(judgement.verdict if judgement else None),
                            ";".join(err_types),
                            wer_val,
                            _fmt_csv_val(model_ver),
                            _fmt_csv_val(sample_rate),
                            audio.language,
                            audio.domain,
                            _fmt_csv_val(snr_db),
                            _fmt_csv_val(rms_dbfs),
                            _fmt_csv_val(peak_dbfs),
                            _fmt_csv_val(clipping_ratio),
                            bool(seg.overlap),
                            ";".join(tag_list),
                            bool(audio.synthetic),
                            seg.status,
                            *([split] if req.split_by_file else []),
                            _fmt_csv_val(audio.content_hash),
                        ]
                    )
                    rttm_lines.append(
                        f"SPEAKER {audio.id} 1 {start_s:.3f} {dur_s:.3f} <NA> <NA> {spk} <NA> <NA>"
                    )
                    split_counts[split] += 1
                    included_audio_ids.add(audio.id)
                    uem_audio_ids.add(audio.id)
                    speaker_ids.add(spk)
                    total_duration_s += dur_s

                for seg in discarded_for_uem:
                    uem_audio_ids.add(seg.audio_id)

                uem_lines = [
                    f"{aid} 1 0.000 {float(audio_map[aid].duration_s or 0.0):.3f}"
                    for aid in sorted(uem_audio_ids)
                    if aid in audio_map
                ]
                zf.writestr("dataset.csv", csv_buf.getvalue())
                jsonl_body = ("\n".join(jsonl_lines) + "\n") if jsonl_lines else ""
                rttm_body = ("\n".join(rttm_lines) + "\n") if rttm_lines else ""
                uem_body = ("\n".join(uem_lines) + "\n") if uem_lines else ""
                zf.writestr("dataset.jsonl", jsonl_body)
                zf.writestr("diarization.rttm", rttm_body)
                zf.writestr("evaluation.uem", uem_body)

            elif req.format == "stt":
                buckets: dict[str, list[dict[str, Any]]] = {}
                csv_buf = io.StringIO()
                csv_cols = [
                    "audio_filepath",
                    "audio_original_filepath",
                    "offset",
                    "end",
                    "duration",
                    "vad_offset",
                    "vad_end",
                    "audio_id",
                    "segment_id",
                    "channel",
                    "speaker_id",
                    "role",
                    "text_written",
                    "text_spoken",
                    "sample_rate",
                    "language",
                    "domain",
                    "snr_db",
                    "rms_dbfs",
                    "peak_dbfs",
                    "clipping_ratio",
                    "tags",
                    "synthetic",
                    *(["split"] if req.split_by_file else []),
                    "content_hash",
                ]
                writer = csv.writer(csv_buf)
                writer.writerow(csv_cols)

                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    asr_tr = asr_trs.get(seg.id)
                    cur_tr = cur_trs.get(seg.current_transcript_id or "") or asr_tr
                    text_written = _to_export_upper(cur_tr.text if cur_tr else "")
                    text_spoken = (
                        cur_tr.text_spoken
                        if cur_tr and cur_tr.text_spoken
                        else normalize_vietnamese_text(text_written)
                    )
                    offset_s = round(seg.start_ms / 1000.0, 3)
                    end_s = round(seg.end_ms / 1000.0, 3)
                    dur_s = round(max(0, seg.end_ms - seg.start_ms) / 1000.0, 3)
                    vad_offset_s = round(seg.vad_start_ms / 1000.0, 3)
                    vad_end_s = round(seg.vad_end_ms / 1000.0, 3)
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )
                    bucket_name = (
                        "synthetic" if (req.separate_synthetic and audio.synthetic) else split
                    )
                    if req.include_audio_clips:
                        audio_ref = f"clips/{seg.id}.wav"
                        wav16 = _get_wav16k(audio)
                        if wav16 is not None and wav16.exists() and seg.end_ms > seg.start_ms:
                            try:
                                zf.writestr(
                                    audio_ref,
                                    slice_wav_bytes(wav16, seg.start_ms, seg.end_ms),
                                )
                            except Exception:
                                pass
                    else:
                        audio_ref = _resolve_stt_uri(audio, seg.channel)

                    snr_db, rms_dbfs, peak_dbfs, clipping_ratio = _extract_metrics(seg)
                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    tag_list = list(seg.tags or [])
                    sample_rate = 16000 if audio.uri_16k else audio.sample_rate
                    rec = {
                        "audio_filepath": audio_ref,
                        "audio_original_filepath": audio.uri_original,
                        "offset": offset_s,
                        "end": end_s,
                        "duration": dur_s,
                        "vad_offset": vad_offset_s,
                        "vad_end": vad_end_s,
                        "text": text_written,
                        "text_written": text_written,
                        "text_spoken": text_spoken,
                        "audio_id": audio.id,
                        "segment_id": seg.id,
                        "channel": seg.channel,
                        "speaker_id": spk,
                        "role": sp.role if sp else None,
                        "sample_rate": sample_rate,
                        "language": audio.language,
                        "domain": audio.domain,
                        "snr_db": snr_db,
                        "rms_dbfs": rms_dbfs,
                        "peak_dbfs": peak_dbfs,
                        "clipping_ratio": clipping_ratio,
                        "tags": tag_list,
                        "synthetic": bool(audio.synthetic),
                        **({"split": bucket_name} if req.split_by_file else {}),
                        "content_hash": audio.content_hash,
                    }
                    writer.writerow(
                        [
                            audio_ref,
                            audio.uri_original,
                            offset_s,
                            end_s,
                            dur_s,
                            vad_offset_s,
                            vad_end_s,
                            audio.id,
                            seg.id,
                            seg.channel,
                            spk,
                            _fmt_csv_val(sp.role if sp else None),
                            text_written,
                            text_spoken,
                            _fmt_csv_val(sample_rate),
                            audio.language,
                            audio.domain,
                            _fmt_csv_val(snr_db),
                            _fmt_csv_val(rms_dbfs),
                            _fmt_csv_val(peak_dbfs),
                            _fmt_csv_val(clipping_ratio),
                            ";".join(tag_list),
                            bool(audio.synthetic),
                            *([bucket_name] if req.split_by_file else []),
                            _fmt_csv_val(audio.content_hash),
                        ]
                    )
                    buckets.setdefault(bucket_name, []).append(rec)
                    split_counts[bucket_name] += 1
                    included_audio_ids.add(audio.id)
                    speaker_ids.add(spk)
                    total_duration_s += dur_s

                for name, records in buckets.items():
                    body = "\n".join(json.dumps(r, ensure_ascii=False) for r in records)
                    zf.writestr(f"{name}.jsonl", (body + "\n") if body else "")
                zf.writestr("metadata.csv", csv_buf.getvalue())

            elif req.format == "tts":
                csv_buf = io.StringIO()
                writer = csv.writer(csv_buf)
                writer.writerow(
                    [
                        "audio_filepath",
                        "offset",
                        "end",
                        "duration",
                        "audio_id",
                        "segment_id",
                        "channel",
                        "speaker_id",
                        "role",
                        "text_written",
                        "text_spoken",
                        "sample_rate",
                        "language",
                        "domain",
                        "snr_db",
                        "rms_dbfs",
                        "peak_dbfs",
                        "clipping_ratio",
                        *(["split"] if req.split_by_file else []),
                        "content_hash",
                    ]
                )
                jsonl_lines: list[str] = []
                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    asr_tr = asr_trs.get(seg.id)
                    cur_tr = cur_trs.get(seg.current_transcript_id or "") or asr_tr
                    text_written = _to_export_upper(cur_tr.text if cur_tr else "")
                    text_spoken = (
                        cur_tr.text_spoken
                        if cur_tr and cur_tr.text_spoken
                        else normalize_vietnamese_text(text_written)
                    )
                    offset_s = round(seg.vad_start_ms / 1000.0, 3)
                    end_s = round(seg.vad_end_ms / 1000.0, 3)
                    dur_s = round(max(0, seg.vad_end_ms - seg.vad_start_ms) / 1000.0, 3)
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )
                    clip_sr: int | None = audio.sample_rate
                    if req.include_audio_clips:
                        audio_ref = f"clips/{seg.id}.wav"
                        clip_bytes, actual_sr = _slice_highres_clip_bytes(
                            audio,
                            seg.vad_start_ms,
                            seg.vad_end_ms,
                            _get_wav16k(audio),
                            self.settings,
                        )
                        if clip_bytes:
                            zf.writestr(audio_ref, clip_bytes)
                            clip_sr = actual_sr
                    else:
                        audio_ref = _resolve_tts_uri(audio)

                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    role = sp.role if sp else None
                    snr_db, rms_dbfs, peak_dbfs, clipping_ratio = _extract_metrics(seg)
                    writer.writerow(
                        [
                            audio_ref,
                            offset_s,
                            end_s,
                            dur_s,
                            audio.id,
                            seg.id,
                            seg.channel,
                            spk,
                            _fmt_csv_val(role),
                            text_written,
                            text_spoken,
                            _fmt_csv_val(clip_sr),
                            audio.language,
                            audio.domain,
                            _fmt_csv_val(snr_db),
                            _fmt_csv_val(rms_dbfs),
                            _fmt_csv_val(peak_dbfs),
                            _fmt_csv_val(clipping_ratio),
                            *([split] if req.split_by_file else []),
                            _fmt_csv_val(audio.content_hash),
                        ]
                    )
                    jsonl_lines.append(
                        json.dumps(
                            {
                                "audio_filepath": audio_ref,
                                "offset": offset_s,
                                "end": end_s,
                                "duration": dur_s,
                                "audio_id": audio.id,
                                "segment_id": seg.id,
                                "channel": seg.channel,
                                "speaker_id": spk,
                                "role": role,
                                "text_written": text_written,
                                "text_spoken": text_spoken,
                                "sample_rate": clip_sr,
                                "language": audio.language,
                                "domain": audio.domain,
                                "snr_db": snr_db,
                                "rms_dbfs": rms_dbfs,
                                "peak_dbfs": peak_dbfs,
                                "clipping_ratio": clipping_ratio,
                                **({"split": split} if req.split_by_file else {}),
                                "content_hash": audio.content_hash,
                            },
                            ensure_ascii=False,
                        )
                    )
                    split_counts[split] += 1
                    included_audio_ids.add(audio.id)
                    speaker_ids.add(spk)
                    total_duration_s += dur_s

                zf.writestr("metadata.csv", csv_buf.getvalue())
                manifest_body = ("\n".join(jsonl_lines) + "\n") if jsonl_lines else ""
                zf.writestr("tts_manifest.jsonl", manifest_body)

            elif req.format == "rttm":
                rttm_lines: list[str] = []
                uem_audio_ids: set[str] = set()
                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    start_s = seg.start_ms / 1000.0
                    dur_s = max(0.0, (seg.end_ms - seg.start_ms) / 1000.0)
                    rttm_lines.append(
                        f"SPEAKER {audio.id} 1 {start_s:.3f} {dur_s:.3f} <NA> <NA> {spk} <NA> <NA>"
                    )
                    split_counts["rttm"] += 1
                    included_audio_ids.add(audio.id)
                    uem_audio_ids.add(audio.id)
                    speaker_ids.add(spk)
                    total_duration_s += dur_s

                for seg in discarded_for_uem:
                    uem_audio_ids.add(seg.audio_id)

                uem_lines = [
                    f"{aid} 1 0.000 {float(audio_map[aid].duration_s or 0.0):.3f}"
                    for aid in sorted(uem_audio_ids)
                    if aid in audio_map
                ]
                files_buf = io.StringIO()
                fwriter = csv.writer(files_buf)
                fwriter.writerow(
                    [
                        "audio_id",
                        "audio_name",
                        "audio_filepath",
                        "duration_s",
                        "channels",
                        "sample_rate",
                        "language",
                        "domain",
                        *(["split"] if req.split_by_file else []),
                        "content_hash",
                    ]
                )
                for aid in sorted(uem_audio_ids):
                    audio = audio_map.get(aid)
                    if audio is None:
                        continue
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )
                    fwriter.writerow(
                        [
                            audio.id,
                            audio.name,
                            _resolve_stt_uri(audio, 0),
                            _fmt_csv_val(audio.duration_s),
                            audio.channels,
                            _fmt_csv_val(audio.sample_rate),
                            audio.language,
                            audio.domain,
                            *([split] if req.split_by_file else []),
                            _fmt_csv_val(audio.content_hash),
                        ]
                    )

                rttm_body = ("\n".join(rttm_lines) + "\n") if rttm_lines else ""
                uem_body = ("\n".join(uem_lines) + "\n") if uem_lines else ""
                zf.writestr("diarization.rttm", rttm_body)
                zf.writestr("evaluation.uem", uem_body)
                zf.writestr("files.csv", files_buf.getvalue())

            elif req.format == "asr_eval":
                csv_buf = io.StringIO()
                writer = csv.writer(csv_buf)
                writer.writerow(
                    [
                        "audio_filepath",
                        "audio_original_filepath",
                        "offset",
                        "end",
                        "duration",
                        "vad_offset",
                        "vad_end",
                        "audio_id",
                        "audio_name",
                        "segment_id",
                        "channel",
                        "speaker_id",
                        "role",
                        "asr_text",
                        "human_text",
                        "text_spoken",
                        "verdict",
                        "error_types",
                        "wer_vs_final",
                        "model_version",
                        "language",
                        "domain",
                        "snr_db",
                        "rms_dbfs",
                        "peak_dbfs",
                        "clipping_ratio",
                        "tags",
                        "status",
                        *(["split"] if req.split_by_file else []),
                    ]
                )
                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    asr_tr = asr_trs.get(seg.id)
                    cur_tr = cur_trs.get(seg.current_transcript_id or "") or asr_tr
                    judgement = latest_judgement.get(seg.id)
                    asr_text = _to_export_upper(asr_tr.text if asr_tr else "")
                    human_text = _to_export_upper(cur_tr.text if cur_tr else "")
                    spoken = (
                        cur_tr.text_spoken
                        if cur_tr and cur_tr.text_spoken
                        else normalize_vietnamese_text(human_text)
                    )
                    wer = (
                        judgement.wer_vs_final
                        if judgement and judgement.wer_vs_final is not None
                        else round(compute_wer(asr_text, human_text), 4)
                    )
                    offset_s = round(seg.start_ms / 1000.0, 3)
                    end_s = round(seg.end_ms / 1000.0, 3)
                    dur_s = round(max(0, seg.end_ms - seg.start_ms) / 1000.0, 3)
                    vad_offset_s = round(seg.vad_start_ms / 1000.0, 3)
                    vad_end_s = round(seg.vad_end_ms / 1000.0, 3)
                    snr_db, rms_dbfs, peak_dbfs, clipping_ratio = _extract_metrics(seg)
                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )
                    writer.writerow(
                        [
                            _resolve_stt_uri(audio, seg.channel),
                            audio.uri_original,
                            offset_s,
                            end_s,
                            dur_s,
                            vad_offset_s,
                            vad_end_s,
                            audio.id,
                            audio.name,
                            seg.id,
                            seg.channel,
                            spk,
                            _fmt_csv_val(sp.role if sp else None),
                            asr_text,
                            human_text,
                            spoken,
                            judgement.verdict if judgement else "",
                            ";".join(judgement.error_types or []) if judgement else "",
                            wer,
                            asr_tr.model_version if asr_tr else "",
                            audio.language,
                            audio.domain,
                            _fmt_csv_val(snr_db),
                            _fmt_csv_val(rms_dbfs),
                            _fmt_csv_val(peak_dbfs),
                            _fmt_csv_val(clipping_ratio),
                            ";".join(seg.tags or []),
                            seg.status,
                            *([split] if req.split_by_file else []),
                        ]
                    )
                    split_counts[split] += 1
                    included_audio_ids.add(audio.id)
                    total_duration_s += dur_s
                zf.writestr("asr_eval.csv", csv_buf.getvalue())

            elif req.format == "llm_correction":
                lines: list[str] = []
                csv_buf = io.StringIO()
                writer = csv.writer(csv_buf)
                writer.writerow(
                    [
                        "audio_id",
                        "segment_id",
                        "offset",
                        "end",
                        "duration",
                        "speaker_id",
                        "role",
                        "asr_text",
                        "target_text",
                        "text_spoken",
                        "error_types",
                        "wer_vs_asr",
                        "model_version",
                        "language",
                        "domain",
                        "snr_db",
                        *(["split"] if req.split_by_file else []),
                    ]
                )
                for seg in eligible:
                    audio = audio_map[seg.audio_id]
                    sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
                    asr_tr = asr_trs.get(seg.id)
                    cur_tr = cur_trs.get(seg.current_transcript_id or "") or asr_tr
                    judgement = latest_judgement.get(seg.id)
                    asr_text = _to_export_upper(asr_tr.text if asr_tr else "")
                    target_text = _to_export_upper(cur_tr.text if cur_tr else "")
                    if not asr_text:
                        continue
                    offset_s = round(seg.start_ms / 1000.0, 3)
                    end_s = round(seg.end_ms / 1000.0, 3)
                    dur_s = round(max(0, seg.end_ms - seg.start_ms) / 1000.0, 3)
                    spk = sp.speaker_id or sp.local_label if sp else "SPK_UNK"
                    role = sp.role if sp else None
                    err_types = list(judgement.error_types or []) if judgement else []
                    wer_val = round(compute_wer(asr_text, target_text), 4)
                    snr_db, _rms, _peak, _clip = _extract_metrics(seg)
                    spoken = normalize_vietnamese_text(target_text)
                    split = (
                        _assign_file_split(audio.id, req.split_seed)
                        if req.split_by_file
                        else "all"
                    )
                    lines.append(
                        json.dumps(
                            {
                                "audio_id": audio.id,
                                "segment_id": seg.id,
                                "offset": offset_s,
                                "end": end_s,
                                "duration": dur_s,
                                "speaker_id": spk,
                                "role": role,
                                "asr_text": asr_text,
                                "target_text": target_text,
                                "text_spoken": spoken,
                                "error_types": err_types,
                                "wer_vs_asr": wer_val,
                                "model_version": asr_tr.model_version if asr_tr else None,
                                "language": audio.language,
                                "domain": audio.domain,
                                "snr_db": snr_db,
                                **({"split": split} if req.split_by_file else {}),
                            },
                            ensure_ascii=False,
                        )
                    )
                    writer.writerow(
                        [
                            audio.id,
                            seg.id,
                            offset_s,
                            end_s,
                            dur_s,
                            spk,
                            _fmt_csv_val(role),
                            asr_text,
                            target_text,
                            spoken,
                            ";".join(err_types),
                            wer_val,
                            asr_tr.model_version if asr_tr else "",
                            audio.language,
                            audio.domain,
                            _fmt_csv_val(snr_db),
                            *([split] if req.split_by_file else []),
                        ]
                    )
                    split_counts[split] += 1
                    included_audio_ids.add(audio.id)
                    total_duration_s += dur_s
                zf.writestr("pairs.jsonl", ("\n".join(lines) + "\n") if lines else "")
                zf.writestr("pairs.csv", csv_buf.getvalue())

            totals_dict: dict[str, Any] = {
                "files": len(included_audio_ids),
                "segments": sum(split_counts.values()),
                "speakers": len(speaker_ids),
                "duration_s": round(total_duration_s, 3),
                "duration_hours": round(total_duration_s / 3600.0, 4),
                "excluded_pii": excluded_pii_count,
                "excluded_min_snr": excluded_snr_count,
            }
            if req.split_by_file:
                totals_dict["by_split"] = dict(split_counts)

            manifest: dict[str, Any] = {
                "schema_version": 1,
                "export_id": export_id,
                "project_id": req.project_id,
                "format": req.format,
                "storage_mode": (
                    "sliced_clips" if req.include_audio_clips else "manifest_only_offset_end"
                ),
                "created_at": utc_now().isoformat(),
                "filter": req.model_dump(),
                "split_strategy": f"by_audio_file (80/10/10, seed={req.split_seed})"
                if req.split_by_file
                else "none",
                "totals": totals_dict,
                "content_hashes": {
                    aid: audio_map[aid].content_hash
                    for aid in sorted(included_audio_ids)
                    if audio_map[aid].content_hash
                },
            }
            zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))

        export_row = ExportJob(
            id=export_id,
            project_id=req.project_id,
            format=req.format,
            filter=req.model_dump(),
            schema_version=1,
            uri=f"local://exports/{req.project_id}/{export_id}/{zip_path.name}",
            manifest=manifest,
            created_by=actor_id,
        )
        self.db.add(export_row)
        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=req.project_id,
                entity="export",
                entity_id=export_id,
                action="create",
                after={
                    "format": req.format,
                    "segments": manifest["totals"]["segments"],
                    "files": manifest["totals"]["files"],
                },
            )
        )
        self.db.commit()
        return self._to_response(export_row, user_id=actor_id)

    def list_exports(
        self,
        project_id: str,
        user_id: str | None = None,
    ) -> list[ExportJobResponse]:
        rows = (
            self.db.execute(
                select(ExportJob)
                .where(ExportJob.project_id == project_id)
                .order_by(ExportJob.created_at.desc())
            )
            .scalars()
            .all()
        )
        return [self._to_response(r, user_id=user_id) for r in rows]

    def get_export(
        self,
        export_id: str,
        user_id: str | None = None,
    ) -> ExportJobResponse:
        row = self.db.get(ExportJob, export_id)
        if row is None:
            raise ExportNotFoundError(f"Export not found: {export_id}")
        return self._to_response(row, user_id=user_id)

    def resolve_export_zip_path(self, export_id: str) -> tuple[ExportJob, Path]:
        row = self.db.get(ExportJob, export_id)
        if row is None:
            raise ExportNotFoundError(f"Export not found: {export_id}")
        root = Path(self.settings.local_storage_root).resolve()
        zip_path = (
            root / "exports" / row.project_id / row.id / f"export_{row.format}.zip"
        ).resolve()
        if not zip_path.is_relative_to(root) or not zip_path.exists():
            raise ExportNotFoundError(f"Export archive missing for: {export_id}")
        return row, zip_path
