"""Media ingest services for web upload, Drop-zone sync, MinIO sync, webhook, and job listing."""

from __future__ import annotations

import hashlib
import io
import shutil
from collections.abc import Iterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO, Literal, TypeVar
from urllib.parse import unquote_plus

from pydantic import BaseModel, Field
from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.orm import Session
from vn_voice_shared.contracts import classify_media_kind, is_supported_media

from voice_api.core.config import Settings
from voice_api.db.base import UtcDatetime, ensure_utc
from voice_api.db.models import (
    AsrJudgement,
    AudioFile,
    AuditLog,
    FileSpeaker,
    Job,
    OverlapRegion,
    Project,
    Review,
    Segment,
    SegmentLineage,
    Task,
    Transcript,
    TranscriptDraft,
    User,
)
from voice_api.services.pipeline_runner import PIPELINE_STEPS, ensure_six_jobs
from voice_api.services.storage import MinioStorageService

_HASH_CHUNK_SIZE = 1024 * 1024  # 1 MiB
_SQL_IN_CHUNK_SIZE = 400
MAX_SYNC_PREVIEW_ITEMS = 200
SYNC_COMMIT_BATCH_SIZE = 50
_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)

_T = TypeVar("_T")


def _chunked(seq: Sequence[_T], size: int = _SQL_IN_CHUNK_SIZE) -> Iterator[Sequence[_T]]:
    for i in range(0, len(seq), size):
        yield seq[i : i + size]


class IngestSyncRequest(BaseModel):
    subdir: str = ""
    dry_run: bool = False
    consent_ok: bool = True


class MinioSyncRequest(BaseModel):
    prefix: str = ""
    dry_run: bool = False
    consent_ok: bool = True


class BatchDeleteAudioRequest(BaseModel):
    audio_ids: list[str] = Field(min_length=1)


class DeleteAudioResponse(BaseModel):
    deleted: bool
    id: str
    name: str


class BatchDeleteAudioResponse(BaseModel):
    deleted_count: int
    deleted_ids: list[str] = Field(default_factory=list)


class AssignFolderRequest(BaseModel):
    audio_ids: list[str] = Field(min_length=1)
    folder_name: str | None = None


class AssignFolderResponse(BaseModel):
    updated_count: int
    folder_name: str | None = None
    audio_ids: list[str] = Field(default_factory=list)


class RenameFolderRequest(BaseModel):
    old_name: str = Field(min_length=1)
    new_name: str | None = None


class RenameFolderResponse(BaseModel):
    old_name: str
    new_name: str | None = None
    updated_count: int = 0


class RetryFailedPipelineRequest(BaseModel):
    audio_ids: list[str] | None = None


class RetryFailedPipelineResponse(BaseModel):
    retried_count: int = 0
    skipped_count: int = 0
    audio_ids: list[str] = Field(default_factory=list)


def _normalize_folder_name(raw: str | None) -> str | None:
    """Normalize a 1-level folder name (first safe path segment, <= 255 chars)."""
    if not raw:
        return None
    parts = [
        p.strip()
        for p in raw.replace("\\", "/").split("/")
        if p.strip() and p.strip() not in {".", ".."}
    ]
    if not parts:
        return None
    return parts[0][:255]


class IngestItemPreview(BaseModel):
    name: str
    source_key: str
    media_kind: Literal["audio", "video", "unknown"]
    original_ext: str
    size_bytes: int = 0
    action: Literal["queued", "would_queue", "duplicate", "unsupported"]
    reason: str = ""


class IngestSyncResponse(BaseModel):
    source: str
    project_id: str
    scanned: int = 0
    queued: int = 0
    skipped_duplicate: int = 0
    skipped_unsupported: int = 0
    audio_ids: list[str] = Field(default_factory=list)
    items: list[IngestItemPreview] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)


class AudioArtifact(BaseModel):
    kind: Literal["original", "archival_audio", "wav_16k", "peaks"]
    label: str
    uri: str


class PipelineJobStatus(BaseModel):
    step: str
    state: str
    error: str | None = None
    started_at: UtcDatetime | None = None
    finished_at: UtcDatetime | None = None
    duration_ms: int | None = None


class AudioAssignmentSummary(BaseModel):
    task_id: str
    assignee_id: str
    assignee_name: str
    assignee_email: str
    segment_count: int
    done_segment_count: int = 0
    submitted_segment_count: int = 0
    remaining_segment_count: int = 0
    segment_indices: list[int] = Field(default_factory=list)
    segment_ranges: list[str] = Field(default_factory=list)
    is_full_file: bool
    state: str
    due_at: UtcDatetime | None = None


class AudioFileDetailResponse(BaseModel):
    id: str
    project_id: str
    name: str
    folder_name: str | None = None
    source: str
    source_key: str | None = None
    content_hash: str | None = None
    media_kind: str
    original_ext: str | None = None
    status: str
    duration_s: float | None = None
    sample_rate: int | None = None
    channels: int = 1
    codec: str | None = None
    snr_db: float | None = None
    consent_ok: bool = True
    assignee_id: str | None = None
    assignee_name: str | None = None
    due_at: UtcDatetime | None = None
    assigned_segment_count: int | None = None
    assigned_segment_ranges: list[str] = Field(default_factory=list)
    done_segment_count: int = 0
    submitted_segment_count: int = 0
    remaining_segment_count: int = 0
    unassigned_segment_count: int = 0
    rejected_segment_count: int = 0
    in_review_segment_count: int = 0
    approved_segment_count: int = 0
    assignments: list[AudioAssignmentSummary] = Field(default_factory=list)
    created_at: UtcDatetime | None = None
    segment_count: int = 0
    artifacts: list[AudioArtifact] = Field(default_factory=list)
    jobs: list[PipelineJobStatus] = Field(default_factory=list)


class AudioFileIdsResponse(BaseModel):
    project_id: str
    total: int = 0
    audio_ids: list[str] = Field(default_factory=list)


class AudioFolderSummary(BaseModel):
    name: str | None = None
    file_count: int = 0
    segment_count: int = 0
    pending_count: int = 0
    failed_count: int = 0


class AudioPageKpis(BaseModel):
    total_files: int = 0
    pending_files: int = 0
    failed_files: int = 0
    assigned_files: int = 0
    unassigned_files: int = 0
    total_segments: int = 0
    done_segments: int = 0
    unassigned_segments: int = 0
    assigned_todo_segments: int = 0
    has_active_jobs: bool = False


class AudioFilePageResponse(BaseModel):
    project_id: str
    total: int = 0
    offset: int = 0
    limit: int = 15
    kpis: AudioPageKpis = Field(default_factory=AudioPageKpis)
    folders: list[AudioFolderSummary] = Field(default_factory=list)
    items: list[AudioFileDetailResponse] = Field(default_factory=list)


class SegmentDetailResponse(BaseModel):
    id: str
    audio_id: str
    seg_index: int = 0
    channel: int
    speaker_local: str | None = None
    role: str | None = None
    vad_start_ms: int
    vad_end_ms: int
    start_ms: int
    end_ms: int
    status: str
    priority: str
    is_done: bool = False
    asr_text: str | None = None
    llm_text: str | None = None
    current_text: str | None = None
    text_spoken: str | None = None
    tags: list[str] = Field(default_factory=list)
    note: str = ""
    verdict: str | None = None
    error_types: list[str] = Field(default_factory=list)
    work_ms: int = 0
    audio_metrics: dict[str, Any] = Field(default_factory=dict)
    model_version: str | None = None
    version: int = 1
    assignee_id: str | None = None
    assignee_name: str | None = None
    assignee_email: str | None = None
    latest_review_decision: str | None = None
    latest_review_reason: str | None = None
    latest_reviewer_name: str | None = None
    latest_reviewed_at: UtcDatetime | None = None
    needs_rework: bool = False


class ProjectSegmentPoolItem(BaseModel):
    id: str
    audio_id: str
    audio_name: str
    seg_index: int
    audio_segment_count: int
    channel: int
    start_ms: int
    end_ms: int
    duration_s: float
    priority: str
    status: str
    is_done: bool
    asr_text: str | None = None
    current_text: str | None = None
    assignee_id: str | None = None
    assignee_name: str | None = None
    assignee_email: str | None = None
    latest_review_decision: str | None = None
    latest_review_reason: str | None = None
    latest_reviewer_name: str | None = None
    latest_reviewed_at: UtcDatetime | None = None
    needs_rework: bool = False


class ProjectSegmentPoolResponse(BaseModel):
    project_id: str
    total: int = 0
    filtered_total: int = 0
    unassigned_count: int = 0
    assigned_todo_count: int = 0
    done_count: int = 0
    items: list[ProjectSegmentPoolItem] = Field(default_factory=list)


class ProjectNotFoundError(LookupError):
    """Raised when the target project does not exist."""


class AudioNotFoundError(LookupError):
    """Raised when the target audio file does not exist."""


class DropzoneDisabledError(RuntimeError):
    """Raised when DROPZONE_ENABLED is false."""


class DuplicateMediaError(RuntimeError):
    """Raised when uploading a file whose SHA-256 already exists in the project."""

    def __init__(self, existing_id: str, existing_name: str) -> None:
        super().__init__(
            f"File trùng nội dung (SHA-256) với '{existing_name}' (id: {existing_id})."
        )
        self.existing_id = existing_id
        self.existing_name = existing_name


class VadRerunBlockedError(RuntimeError):
    """Raised when rerunning VAD on an audio file that already has human edits (v3 guard)."""


def _validate_safe_subpath(root: Path, *parts: str) -> Path:
    resolved_root = root.resolve()
    candidate = resolved_root
    for part in parts:
        cleaned = part.strip().replace("\\", "/")
        if not cleaned:
            continue
        p = Path(cleaned)
        if p.is_absolute() or ".." in p.parts:
            raise ValueError(f"Unsafe path segment rejected: {part!r}")
        candidate = candidate / p
    resolved_target = candidate.resolve()
    if not resolved_target.is_relative_to(resolved_root):
        raise ValueError(f"Resolved path escapes drop-zone root: {resolved_target}")
    return resolved_target


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(_HASH_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_media_kind(filename: str) -> Literal["audio", "video", "unknown"]:
    try:
        return classify_media_kind(filename)
    except ValueError:
        return "unknown"


def _build_artifacts(audio: AudioFile) -> list[AudioArtifact]:
    artifacts: list[AudioArtifact] = [
        AudioArtifact(
            kind="original",
            label="Nguồn gốc (video extract-only)" if audio.media_kind == "video" else "File gốc",
            uri=audio.uri_original,
        )
    ]
    if audio.media_kind == "video" and audio.uri_16k:
        first_16k = audio.uri_16k[0]
        base_prefix = first_16k.rsplit("/", 1)[0]
        artifacts.append(
            AudioArtifact(
                kind="archival_audio",
                label="Audio gốc lossless (FLAC · cho TTS v1.1)",
                uri=f"{base_prefix}/original_audio.flac",
            )
        )
    for idx, uri in enumerate(audio.uri_16k or []):
        label = (
            f"WAV 16 kHz kênh {idx} (VAD/ASR)"
            if len(audio.uri_16k) > 1
            else "WAV 16 kHz mono (VAD/ASR)"
        )
        artifacts.append(AudioArtifact(kind="wav_16k", label=label, uri=uri))
    if audio.uri_peaks:
        artifacts.append(
            AudioArtifact(kind="peaks", label="Waveform peaks JSON", uri=audio.uri_peaks)
        )
    return artifacts


def _job_duration_ms(job: Job) -> int | None:
    if job.started_at and job.finished_at:
        return max(0, int((job.finished_at - job.started_at).total_seconds() * 1000))
    return None


def _format_segment_ranges(indices: list[int]) -> list[str]:
    """Compress sorted 1-based segment indices into human labels like ['#1–#16', '#20']."""
    if not indices:
        return []
    ordered = sorted(set(indices))
    ranges: list[str] = []
    start = prev = ordered[0]
    for idx in ordered[1:]:
        if idx == prev + 1:
            prev = idx
            continue
        ranges.append(f"#{start}" if start == prev else f"#{start}–#{prev}")
        start = prev = idx
    ranges.append(f"#{start}" if start == prev else f"#{start}–#{prev}")
    return ranges


def compute_needs_rework_ids(
    db: Session,
    segs: list[Segment],
) -> set[str]:
    """Segments in `editing` with a reject review newer than latest judgement/human edit."""
    editing_ids = [s.id for s in segs if s.status == "editing"]
    if not editing_ids:
        return set()

    rev_rows: list[Review] = []
    for chunk in _chunked(editing_ids):
        rev_rows.extend(
            db.execute(
                select(Review).where(Review.segment_id.in_(chunk))
            )
            .scalars()
            .all()
        )
    rev_rows.sort(
        key=lambda r: (ensure_utc(r.created_at) or _EPOCH_UTC, r.id),
        reverse=True,
    )
    latest_rev: dict[str, Review] = {}
    for r in rev_rows:
        latest_rev.setdefault(r.segment_id, r)
    rejected_ids = [sid for sid, r in latest_rev.items() if r.decision == "reject"]
    if not rejected_ids:
        return set()

    latest_work: dict[str, Any] = {}
    for chunk in _chunked(rejected_ids):
        for sid, cat in db.execute(
            select(AsrJudgement.segment_id, AsrJudgement.created_at).where(
                AsrJudgement.segment_id.in_(chunk)
            )
        ).all():
            dt = ensure_utc(cat)
            if dt and (sid not in latest_work or dt > latest_work[sid]):
                latest_work[sid] = dt
    for chunk in _chunked(rejected_ids):
        for sid, cat in db.execute(
            select(Transcript.segment_id, Transcript.created_at).where(
                Transcript.segment_id.in_(chunk),
                Transcript.source == "human",
            )
        ).all():
            dt = ensure_utc(cat)
            if dt and (sid not in latest_work or dt > latest_work[sid]):
                latest_work[sid] = dt

    needs: set[str] = set()
    for sid in rejected_ids:
        rev_dt = ensure_utc(latest_rev[sid].created_at)
        work_dt = latest_work.get(sid)
        if rev_dt is None or work_dt is None or work_dt <= rev_dt:
            needs.add(sid)
    return needs


def classify_audio_segments_done(
    db: Session,
    audio_ids: list[str],
) -> tuple[dict[str, list[Segment]], set[str]]:
    """Load non-superseded segments ordered chronologically and identify worked/done ones."""
    segs_by_audio: dict[str, list[Segment]] = {aid: [] for aid in audio_ids}
    if not audio_ids:
        return segs_by_audio, set()

    all_segs: list[Segment] = []
    for chunk in _chunked(audio_ids):
        all_segs.extend(
            db.execute(
                select(Segment)
                .where(Segment.audio_id.in_(chunk), Segment.superseded.is_(False))
            )
            .scalars()
            .all()
        )
    all_segs.sort(key=lambda s: (s.audio_id, s.start_ms, s.id))
    seg_ids: list[str] = []
    done_seg_ids: set[str] = set()
    for seg in all_segs:
        segs_by_audio.setdefault(seg.audio_id, []).append(seg)
        seg_ids.append(seg.id)
        if (
            seg.status in {"accepted", "approved", "discarded", "in_review"}
            or seg.last_editor_id is not None
        ):
            done_seg_ids.add(seg.id)

    if seg_ids:
        for chunk in _chunked(seg_ids):
            judged = (
                db.execute(
                    select(AsrJudgement.segment_id).where(AsrJudgement.segment_id.in_(chunk))
                )
                .scalars()
                .all()
            )
            done_seg_ids.update(judged)
        for chunk in _chunked(seg_ids):
            human_edited = (
                db.execute(
                    select(Transcript.segment_id).where(
                        Transcript.segment_id.in_(chunk),
                        Transcript.source == "human",
                    )
                )
                .scalars()
                .all()
            )
            done_seg_ids.update(human_edited)

    # Rejected segments awaiting rework are NEVER considered done
    needs_rework_ids = compute_needs_rework_ids(db, list(all_segs))
    done_seg_ids.difference_update(needs_rework_ids)

    return segs_by_audio, done_seg_ids


class IngestService:
    def __init__(self, db: Session, storage: MinioStorageService, settings: Settings) -> None:
        self.db = db
        self.storage = storage
        self.settings = settings

    def _require_project(self, project_id: str) -> Project:
        project = self.db.get(Project, project_id)
        if project is None:
            raise ProjectNotFoundError(f"Project not found: {project_id}")
        return project

    def _find_duplicate(
        self,
        project_id: str,
        source_key: str | None,
        content_hash: str | None,
    ) -> AudioFile | None:
        clauses = []
        if source_key:
            clauses.append(AudioFile.source_key == source_key)
        if content_hash:
            clauses.append(AudioFile.content_hash == content_hash)
        if not clauses:
            return None
        stmt = select(AudioFile).where(AudioFile.project_id == project_id, or_(*clauses)).limit(1)
        return self.db.execute(stmt).scalar_one_or_none()

    def _enqueue_audio(
        self,
        *,
        project_id: str,
        name: str,
        uri_original: str,
        source: str,
        source_key: str,
        content_hash: str | None,
        media_kind: str,
        original_ext: str,
        consent_ok: bool,
        folder_name: str | None = None,
        audio_id: str | None = None,
        actor_id: str | None = None,
    ) -> AudioFile:
        clean_folder = _normalize_folder_name(folder_name)
        kwargs: dict[str, Any] = {
            "project_id": project_id,
            "name": name,
            "folder_name": clean_folder,
            "uri_original": uri_original,
            "uri_16k": [],
            "source": source,
            "source_key": source_key,
            "content_hash": content_hash,
            "media_kind": media_kind,
            "original_ext": original_ext,
            "consent_ok": consent_ok,
            "status": "pending",
        }
        if audio_id is not None:
            kwargs["id"] = audio_id
        audio = AudioFile(**kwargs)
        self.db.add(audio)
        self.db.flush()
        ensure_six_jobs(self.db, audio.id)
        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=project_id,
                entity="audio_file",
                entity_id=audio.id,
                action="upload" if source == "upload" else "ingest",
                after={
                    "name": name,
                    "source": source,
                    "media_kind": media_kind,
                    "folder_name": clean_folder,
                },
            )
        )
        return audio

    def _to_detail_responses(
        self,
        audios: list[AudioFile],
        for_user_id: str | None = None,
    ) -> list[AudioFileDetailResponse]:
        if not audios:
            return []

        audio_ids = [a.id for a in audios]
        jobs_by_audio: dict[str, dict[str, Job]] = {aid: {} for aid in audio_ids}
        for chunk in _chunked(audio_ids):
            for job in self.db.execute(select(Job).where(Job.audio_id.in_(chunk))).scalars().all():
                jobs_by_audio.setdefault(job.audio_id, {})[job.step] = job

        segs_by_audio, done_seg_ids = classify_audio_segments_done(self.db, audio_ids)
        all_segs_flat: list[Segment] = []
        for aid in audio_ids:
            all_segs_flat.extend(segs_by_audio.get(aid, []))
        needs_rework_ids = compute_needs_rework_ids(self.db, all_segs_flat)

        tasks_by_audio: dict[str, list[Task]] = {aid: [] for aid in audio_ids}
        task_rows: list[Task] = []
        for chunk in _chunked(audio_ids):
            task_rows.extend(
                self.db.execute(
                    select(Task).where(Task.audio_id.in_(chunk), Task.type == "annotate")
                )
                .scalars()
                .all()
            )
        task_rows.sort(key=lambda t: (ensure_utc(t.created_at) or _EPOCH_UTC, t.id))
        for t in task_rows:
            tasks_by_audio.setdefault(t.audio_id, []).append(t)

        user_ids: set[str] = {t.assignee_id for t in task_rows}
        for audio in audios:
            if audio.assignee_id:
                user_ids.add(audio.assignee_id)
        user_map: dict[str, User] = {}
        if user_ids:
            uid_list = list(user_ids)
            for chunk in _chunked(uid_list):
                for u in (
                    self.db.execute(select(User).where(User.id.in_(chunk))).scalars().all()
                ):
                    user_map[u.id] = u

        responses: list[AudioFileDetailResponse] = []
        for audio in audios:
            job_rows = jobs_by_audio.get(audio.id, {})
            jobs = [
                PipelineJobStatus(
                    step=step,
                    state=job_rows[step].state if step in job_rows else "queued",
                    error=job_rows[step].error if step in job_rows else None,
                    started_at=job_rows[step].started_at if step in job_rows else None,
                    finished_at=job_rows[step].finished_at if step in job_rows else None,
                    duration_ms=_job_duration_ms(job_rows[step]) if step in job_rows else None,
                )
                for step in PIPELINE_STEPS
            ]
            audio_segs = segs_by_audio.get(audio.id, [])
            seg_count = len(audio_segs)
            all_seg_ids = [s.id for s in audio_segs]
            seg_index_by_id = {s.id: idx + 1 for idx, s in enumerate(audio_segs)}
            done_file_count = sum(1 for sid in all_seg_ids if sid in done_seg_ids)
            submitted_seg_ids = {
                s.id
                for s in audio_segs
                if s.status in {"accepted", "approved", "in_review", "discarded"}
                and s.id not in needs_rework_ids
            }
            submitted_file_count = len(submitted_seg_ids)
            remaining_file_count = max(0, seg_count - done_file_count)
            in_review_file_count = sum(1 for s in audio_segs if s.status == "in_review")
            approved_file_count = sum(1 for s in audio_segs if s.status == "approved")
            rejected_file_count = sum(1 for sid in all_seg_ids if sid in needs_rework_ids)

            a_tasks = tasks_by_audio.get(audio.id, [])
            assigned_seg_set: set[str] = set()
            assignments: list[AudioAssignmentSummary] = []
            for t in a_tasks:
                u = user_map.get(t.assignee_id)
                seg_ids = list(t.segment_ids or [])
                is_full = len(seg_ids) == 0
                effective_ids = all_seg_ids if is_full else seg_ids
                assigned_seg_set.update(effective_ids)
                indices = sorted(
                    seg_index_by_id[sid] for sid in effective_ids if sid in seg_index_by_id
                )
                done_cnt = sum(1 for sid in effective_ids if sid in done_seg_ids)
                rem_cnt = max(0, len(effective_ids) - done_cnt)
                assignments.append(
                    AudioAssignmentSummary(
                        task_id=t.id,
                        assignee_id=t.assignee_id,
                        assignee_name=(u.full_name or u.email) if u else t.assignee_id,
                        assignee_email=u.email if u else "",
                        segment_count=len(effective_ids),
                        done_segment_count=done_cnt,
                        remaining_segment_count=rem_cnt,
                        segment_indices=indices,
                        segment_ranges=_format_segment_ranges(indices),
                        is_full_file=is_full,
                        state=t.state,
                        due_at=t.due_at,
                    )
                )

            if not assignments and audio.assignee_id:
                u = user_map.get(audio.assignee_id)
                done_cnt = sum(1 for sid in all_seg_ids if sid in done_seg_ids)
                indices = list(range(1, seg_count + 1))
                assigned_seg_set.update(all_seg_ids)
                assignments.append(
                    AudioAssignmentSummary(
                        task_id=f"legacy:{audio.id}",
                        assignee_id=audio.assignee_id,
                        assignee_name=(u.full_name or u.email) if u else audio.assignee_id,
                        assignee_email=u.email if u else "",
                        segment_count=seg_count,
                        done_segment_count=done_cnt,
                        remaining_segment_count=max(0, seg_count - done_cnt),
                        segment_indices=indices,
                        segment_ranges=_format_segment_ranges(indices),
                        is_full_file=True,
                        state="done" if audio.status == "done" else "todo",
                        due_at=audio.due_at,
                    )
                )

            unassigned_file_count = sum(1 for sid in all_seg_ids if sid not in assigned_seg_set)

            assignee_name: str | None = None
            if audio.assignee_id and audio.assignee_id in user_map:
                au = user_map[audio.assignee_id]
                assignee_name = au.full_name or au.email
            elif len(assignments) == 1:
                assignee_name = assignments[0].assignee_name

            assigned_seg_count: int | None = None
            assigned_seg_ranges: list[str] = []
            if for_user_id:
                my_tasks = [t for t in a_tasks if t.assignee_id == for_user_id]
                if (audio.assignee_id == for_user_id and not my_tasks) or any(
                    not (t.segment_ids or []) for t in my_tasks
                ):
                    assigned_seg_count = seg_count
                    assigned_seg_ranges = _format_segment_ranges(list(range(1, seg_count + 1)))
                else:
                    my_seg_ids: set[str] = set()
                    for t in my_tasks:
                        my_seg_ids.update(t.segment_ids or [])
                    assigned_seg_count = len(my_seg_ids)
                    my_indices = sorted(
                        seg_index_by_id[sid] for sid in my_seg_ids if sid in seg_index_by_id
                    )
                    assigned_seg_ranges = _format_segment_ranges(my_indices)
                    done_file_count = sum(1 for sid in my_seg_ids if sid in done_seg_ids)
                    submitted_file_count = sum(
                        1 for sid in my_seg_ids if sid in submitted_seg_ids
                    )
                    remaining_file_count = max(0, len(my_seg_ids) - done_file_count)
                    in_review_file_count = sum(
                        1 for s in audio_segs if s.id in my_seg_ids and s.status == "in_review"
                    )
                    approved_file_count = sum(
                        1 for s in audio_segs if s.id in my_seg_ids and s.status == "approved"
                    )
                    rejected_file_count = sum(1 for sid in my_seg_ids if sid in needs_rework_ids)

            responses.append(
                AudioFileDetailResponse(
                    id=audio.id,
                    project_id=audio.project_id,
                    name=audio.name,
                    folder_name=audio.folder_name,
                    source=audio.source,
                    source_key=audio.source_key,
                    content_hash=audio.content_hash,
                    media_kind=audio.media_kind,
                    original_ext=audio.original_ext,
                    status=audio.status,
                    duration_s=audio.duration_s,
                    sample_rate=audio.sample_rate,
                    channels=audio.channels,
                    codec=audio.codec,
                    snr_db=audio.snr_db,
                    consent_ok=audio.consent_ok,
                    assignee_id=audio.assignee_id,
                    assignee_name=assignee_name,
                    due_at=audio.due_at,
                    assigned_segment_count=assigned_seg_count,
                    assigned_segment_ranges=assigned_seg_ranges,
                    done_segment_count=done_file_count,
                    submitted_segment_count=submitted_file_count,
                    remaining_segment_count=remaining_file_count,
                    unassigned_segment_count=unassigned_file_count,
                    rejected_segment_count=rejected_file_count,
                    in_review_segment_count=in_review_file_count,
                    approved_segment_count=approved_file_count,
                    assignments=assignments,
                    created_at=audio.created_at,
                    segment_count=seg_count,
                    artifacts=_build_artifacts(audio),
                    jobs=jobs,
                )
            )
        return responses

    def _to_detail_response(
        self,
        audio: AudioFile,
        for_user_id: str | None = None,
    ) -> AudioFileDetailResponse:
        return self._to_detail_responses([audio], for_user_id=for_user_id)[0]

    def list_audio_segments(
        self,
        audio_id: str,
        allowed_segment_ids: set[str] | None = None,
    ) -> list[SegmentDetailResponse]:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")
        if allowed_segment_ids is not None and not allowed_segment_ids:
            return []
        speakers = {
            sp.id: sp
            for sp in self.db.execute(select(FileSpeaker).where(FileSpeaker.audio_id == audio_id))
            .scalars()
            .all()
        }
        segs_by_audio, done_seg_ids = classify_audio_segments_done(self.db, [audio_id])
        all_segs = segs_by_audio.get(audio_id, [])
        needs_rework_ids = compute_needs_rework_ids(self.db, all_segs)
        seg_index_by_id = {s.id: idx + 1 for idx, s in enumerate(all_segs)}

        task_rows = (
            self.db.execute(
                select(Task)
                .where(Task.audio_id == audio_id, Task.type == "annotate")
                .order_by(Task.created_at.asc(), Task.id.asc())
            )
            .scalars()
            .all()
        )
        owner_of_seg: dict[str, str] = {}
        user_ids: set[str] = set()
        for t in task_rows:
            user_ids.add(t.assignee_id)
            t_sids = list(t.segment_ids or [])
            if t_sids:
                for sid in t_sids:
                    owner_of_seg[sid] = t.assignee_id
            else:
                for s in all_segs:
                    owner_of_seg.setdefault(s.id, t.assignee_id)
        if audio.assignee_id:
            user_ids.add(audio.assignee_id)
            if not task_rows:
                for s in all_segs:
                    owner_of_seg.setdefault(s.id, audio.assignee_id)
        user_map: dict[str, User] = {}
        if user_ids:
            for chunk in _chunked(list(user_ids)):
                for u in (
                    self.db.execute(select(User).where(User.id.in_(chunk))).scalars().all()
                ):
                    user_map[u.id] = u

        if allowed_segment_ids is not None:
            segs = [s for s in all_segs if s.id in allowed_segment_ids]
        else:
            segs = all_segs

        seg_ids = [s.id for s in segs]
        latest_judgement: dict[str, AsrJudgement] = {}
        latest_review: dict[str, Review] = {}
        transcripts_by_seg: dict[str, list[Transcript]] = {}
        if seg_ids:
            judgements: list[AsrJudgement] = []
            for chunk in _chunked(seg_ids):
                judgements.extend(
                    self.db.execute(
                        select(AsrJudgement).where(AsrJudgement.segment_id.in_(chunk))
                    )
                    .scalars()
                    .all()
                )
            judgements.sort(
                key=lambda j: (ensure_utc(j.created_at) or _EPOCH_UTC, j.id),
                reverse=True,
            )
            for j in judgements:
                latest_judgement.setdefault(j.segment_id, j)

            rev_rows: list[Review] = []
            for chunk in _chunked(seg_ids):
                rev_rows.extend(
                    self.db.execute(select(Review).where(Review.segment_id.in_(chunk)))
                    .scalars()
                    .all()
                )
            rev_rows.sort(
                key=lambda rv: (ensure_utc(rv.created_at) or _EPOCH_UTC, rv.id),
                reverse=True,
            )
            for rv in rev_rows:
                latest_review.setdefault(rv.segment_id, rv)

            rev_user_ids = {rv.reviewer_id for rv in latest_review.values()} - set(user_map.keys())
            if rev_user_ids:
                for chunk in _chunked(list(rev_user_ids)):
                    for ru in (
                        self.db.execute(select(User).where(User.id.in_(chunk))).scalars().all()
                    ):
                        user_map[ru.id] = ru

            all_trs: list[Transcript] = []
            for chunk in _chunked(seg_ids):
                all_trs.extend(
                    self.db.execute(
                        select(Transcript).where(Transcript.segment_id.in_(chunk))
                    )
                    .scalars()
                    .all()
                )
            all_trs.sort(
                key=lambda t: (ensure_utc(t.created_at) or _EPOCH_UTC, t.id),
                reverse=True,
            )
            for tr in all_trs:
                transcripts_by_seg.setdefault(tr.segment_id, []).append(tr)

        results: list[SegmentDetailResponse] = []
        for seg in segs:
            trs = transcripts_by_seg.get(seg.id, [])
            asr_tr = next((t for t in trs if t.source == "asr"), None)
            llm_tr = next((t for t in trs if t.source == "llm"), None)
            cur_tr = next((t for t in trs if t.id == seg.current_transcript_id), None) or asr_tr
            sp = speakers.get(seg.file_speaker_id) if seg.file_speaker_id else None
            judgement = latest_judgement.get(seg.id)
            lr = latest_review.get(seg.id)
            lr_user = user_map.get(lr.reviewer_id) if lr else None
            owner_id = owner_of_seg.get(seg.id)
            owner = user_map.get(owner_id) if owner_id else None
            results.append(
                SegmentDetailResponse(
                    id=seg.id,
                    audio_id=seg.audio_id,
                    seg_index=seg_index_by_id.get(seg.id, 0),
                    channel=seg.channel,
                    speaker_local=sp.local_label if sp else None,
                    role=sp.role if sp else None,
                    vad_start_ms=seg.vad_start_ms,
                    vad_end_ms=seg.vad_end_ms,
                    start_ms=seg.start_ms,
                    end_ms=seg.end_ms,
                    status=seg.status,
                    priority=seg.priority,
                    is_done=seg.id in done_seg_ids,
                    asr_text=asr_tr.text if asr_tr else None,
                    llm_text=llm_tr.text if llm_tr else None,
                    current_text=cur_tr.text if cur_tr else None,
                    text_spoken=cur_tr.text_spoken if cur_tr else None,
                    tags=list(seg.tags or []),
                    note=seg.note or "",
                    verdict=judgement.verdict if judgement else None,
                    error_types=list(judgement.error_types or []) if judgement else [],
                    work_ms=int(seg.work_ms or 0),
                    audio_metrics=dict(seg.audio_metrics or {}),
                    model_version=asr_tr.model_version if asr_tr else None,
                    version=seg.version,
                    assignee_id=owner_id,
                    assignee_name=(owner.full_name or owner.email) if owner else None,
                    assignee_email=owner.email if owner else None,
                    latest_review_decision=lr.decision if lr else None,
                    latest_review_reason=lr.reason if lr else None,
                    latest_reviewer_name=(lr_user.full_name or lr_user.email)
                    if lr_user
                    else (lr.reviewer_id if lr else None),
                    latest_reviewed_at=ensure_utc(lr.created_at) if lr else None,
                    needs_rework=seg.id in needs_rework_ids,
                )
            )
        return results

    def list_project_segments(
        self,
        project_id: str,
        *,
        audio_id: str | None = None,
        assignee_id: str | None = None,
        priority: str | None = None,
        work_state: str | None = None,
        q: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> ProjectSegmentPoolResponse:
        self._require_project(project_id)
        audios = (
            self.db.execute(
                select(AudioFile)
                .where(AudioFile.project_id == project_id)
                .order_by(AudioFile.created_at.desc(), AudioFile.id.asc())
            )
            .scalars()
            .all()
        )
        if not audios:
            return ProjectSegmentPoolResponse(project_id=project_id)

        audio_ids = [a.id for a in audios]
        audio_map = {a.id: a for a in audios}
        segs_by_audio, done_seg_ids = classify_audio_segments_done(self.db, audio_ids)

        all_seg_ids: list[str] = []
        seg_index_by_id: dict[str, int] = {}
        for a in audios:
            for idx, s in enumerate(segs_by_audio.get(a.id, []), start=1):
                all_seg_ids.append(s.id)
                seg_index_by_id[s.id] = idx

        task_rows = (
            self.db.execute(
                select(Task)
                .where(Task.project_id == project_id, Task.type == "annotate")
                .order_by(Task.created_at.asc(), Task.id.asc())
            )
            .scalars()
            .all()
        )
        tasks_by_audio: dict[str, list[Task]] = {aid: [] for aid in audio_ids}
        owner_of_seg: dict[str, str] = {}
        user_ids: set[str] = set()
        for t in task_rows:
            tasks_by_audio.setdefault(t.audio_id, []).append(t)
            user_ids.add(t.assignee_id)
            t_sids = list(t.segment_ids or [])
            if t_sids:
                for sid in t_sids:
                    owner_of_seg[sid] = t.assignee_id
            else:
                for s in segs_by_audio.get(t.audio_id, []):
                    owner_of_seg.setdefault(s.id, t.assignee_id)
        for a in audios:
            if a.assignee_id:
                user_ids.add(a.assignee_id)
                if not tasks_by_audio.get(a.id):
                    for s in segs_by_audio.get(a.id, []):
                        owner_of_seg.setdefault(s.id, a.assignee_id)

        user_map: dict[str, User] = {}
        if user_ids:
            for chunk in _chunked(list(user_ids)):
                for u in self.db.execute(select(User).where(User.id.in_(chunk))).scalars().all():
                    user_map[u.id] = u

        asr_by_seg: dict[str, str] = {}
        cur_by_seg: dict[str, str] = {}
        cur_tr_id_by_seg: dict[str, str | None] = {}
        for a in audios:
            for s in segs_by_audio.get(a.id, []):
                cur_tr_id_by_seg[s.id] = s.current_transcript_id
        if all_seg_ids:
            trs: list[Transcript] = []
            for chunk in _chunked(all_seg_ids):
                trs.extend(
                    self.db.execute(
                        select(Transcript).where(Transcript.segment_id.in_(chunk))
                    )
                    .scalars()
                    .all()
                )
            trs.sort(
                key=lambda t: ensure_utc(t.created_at) or _EPOCH_UTC,
                reverse=True,
            )
            for tr in trs:
                if tr.source == "asr" and tr.segment_id not in asr_by_seg:
                    asr_by_seg[tr.segment_id] = tr.text
                if tr.id == cur_tr_id_by_seg.get(tr.segment_id):
                    cur_by_seg[tr.segment_id] = tr.text

        total = 0
        unassigned_count = 0
        assigned_todo_count = 0
        done_count = 0
        q_norm = (q or "").strip().lower()
        filtered: list[ProjectSegmentPoolItem] = []

        for a in audios:
            a_segs = segs_by_audio.get(a.id, [])
            a_seg_count = len(a_segs)
            for s in a_segs:
                total += 1
                is_done = s.id in done_seg_ids
                owner_id = owner_of_seg.get(s.id)
                if is_done:
                    done_count += 1
                elif owner_id:
                    assigned_todo_count += 1
                else:
                    unassigned_count += 1

                if audio_id and a.id != audio_id:
                    continue
                if assignee_id == "unassigned":
                    if owner_id is not None:
                        continue
                elif assignee_id and owner_id != assignee_id:
                    continue
                if priority and s.priority != priority:
                    continue
                if work_state == "done" and not is_done:
                    continue
                if work_state == "todo" and is_done:
                    continue

                asr_text = asr_by_seg.get(s.id)
                cur_text = cur_by_seg.get(s.id) or asr_text
                if q_norm:
                    hay = f"{audio_map[a.id].name} {asr_text or ''} {cur_text or ''}".lower()
                    if q_norm not in hay:
                        continue

                owner = user_map.get(owner_id) if owner_id else None
                filtered.append(
                    ProjectSegmentPoolItem(
                        id=s.id,
                        audio_id=a.id,
                        audio_name=a.name,
                        seg_index=seg_index_by_id[s.id],
                        audio_segment_count=a_seg_count,
                        channel=s.channel,
                        start_ms=s.start_ms,
                        end_ms=s.end_ms,
                        duration_s=round(max(0, s.end_ms - s.start_ms) / 1000.0, 2),
                        priority=s.priority,
                        status=s.status,
                        is_done=is_done,
                        asr_text=asr_text,
                        current_text=cur_text,
                        assignee_id=owner_id,
                        assignee_name=(owner.full_name or owner.email) if owner else None,
                        assignee_email=owner.email if owner else None,
                    )
                )

        return ProjectSegmentPoolResponse(
            project_id=project_id,
            total=total,
            filtered_total=len(filtered),
            unassigned_count=unassigned_count,
            assigned_todo_count=assigned_todo_count,
            done_count=done_count,
            items=filtered[offset : offset + limit],
        )

    def list_audio_speakers(self, audio_id: str) -> list[dict[str, Any]]:
        if self.db.get(AudioFile, audio_id) is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")
        rows = (
            self.db.execute(select(FileSpeaker).where(FileSpeaker.audio_id == audio_id))
            .scalars()
            .all()
        )
        return [
            {
                "id": sp.id,
                "audio_id": sp.audio_id,
                "local_label": sp.local_label,
                "role": sp.role,
                "speaker_id": sp.speaker_id,
            }
            for sp in rows
        ]

    def _build_audio_filter_stmt(
        self,
        project_id: str,
        *,
        folder_name: str | None = None,
        status_filter: str = "all",
        q: str | None = None,
        assignee_id: str | None = None,
    ):
        stmt = select(AudioFile).where(AudioFile.project_id == project_id)
        if assignee_id is not None:
            my_task_exists = (
                select(Task.id)
                .where(
                    Task.audio_id == AudioFile.id,
                    Task.type == "annotate",
                    Task.assignee_id == assignee_id,
                )
                .exists()
            )
            stmt = stmt.where(or_(AudioFile.assignee_id == assignee_id, my_task_exists))

        if folder_name == "__ungrouped__":
            stmt = stmt.where(AudioFile.folder_name.is_(None))
        elif folder_name and folder_name != "all":
            stmt = stmt.where(AudioFile.folder_name == folder_name)

        q_clean = (q or "").strip()
        if q_clean:
            pattern = f"%{q_clean}%"
            stmt = stmt.where(
                or_(
                    AudioFile.name.ilike(pattern),
                    AudioFile.folder_name.ilike(pattern),
                )
            )

        has_any_task = (
            select(Task.id)
            .where(Task.audio_id == AudioFile.id, Task.type == "annotate")
            .exists()
        )
        is_assigned_expr = or_(AudioFile.assignee_id.is_not(None), has_any_task)
        if status_filter == "pending":
            stmt = stmt.where(AudioFile.status == "pending")
        elif status_filter == "failed":
            stmt = stmt.where(AudioFile.status == "failed")
        elif status_filter == "assigned":
            stmt = stmt.where(is_assigned_expr)
        elif status_filter == "unassigned":
            stmt = stmt.where(~is_assigned_expr)
        return stmt

    def list_project_audio_ids(
        self,
        project_id: str,
        *,
        folder_name: str | None = None,
        status_filter: str = "all",
        q: str | None = None,
        assignee_id: str | None = None,
    ) -> AudioFileIdsResponse:
        self._require_project(project_id)
        filtered = self._build_audio_filter_stmt(
            project_id,
            folder_name=folder_name,
            status_filter=status_filter,
            q=q,
            assignee_id=assignee_id,
        )
        sub = filtered.subquery()
        ids = (
            self.db.execute(
                select(sub.c.id).order_by(sub.c.created_at.desc(), sub.c.id.asc())
            )
            .scalars()
            .all()
        )
        return AudioFileIdsResponse(project_id=project_id, total=len(ids), audio_ids=list(ids))

    def list_project_audio_page(
        self,
        project_id: str,
        *,
        folder_name: str | None = None,
        status_filter: str = "all",
        q: str | None = None,
        limit: int = 15,
        offset: int = 0,
        assignee_id: str | None = None,
    ) -> AudioFilePageResponse:
        """Server-side paginated listing with SQL-aggregated KPIs and folder counts."""
        self._require_project(project_id)
        base_stmt = self._build_audio_filter_stmt(
            project_id,
            folder_name=None,
            status_filter="all",
            q=None,
            assignee_id=assignee_id,
        )
        base_sub = base_stmt.subquery()

        # 1. Per-folder file / pending / failed aggregates + global file KPIs
        folder_rows = self.db.execute(
            select(
                base_sub.c.folder_name,
                func.count(base_sub.c.id),
                func.sum(case((base_sub.c.status == "pending", 1), else_=0)),
                func.sum(case((base_sub.c.status == "failed", 1), else_=0)),
            ).group_by(base_sub.c.folder_name)
        ).all()

        folder_map: dict[str | None, AudioFolderSummary] = {}
        total_files = 0
        pending_files = 0
        failed_files = 0
        for fname, fcnt, pcnt, errcnt in folder_rows:
            fc = int(fcnt or 0)
            pc = int(pcnt or 0)
            ec = int(errcnt or 0)
            total_files += fc
            pending_files += pc
            failed_files += ec
            folder_map[fname] = AudioFolderSummary(
                name=fname,
                file_count=fc,
                segment_count=0,
                pending_count=pc,
                failed_count=ec,
            )

        # 2. Per-folder segment counts + total segments
        seg_rows = self.db.execute(
            select(
                base_sub.c.folder_name,
                func.count(Segment.id),
            )
            .join(Segment, Segment.audio_id == base_sub.c.id)
            .where(Segment.superseded.is_(False))
            .group_by(base_sub.c.folder_name)
        ).all()
        total_segments = 0
        for fname, scnt in seg_rows:
            sc = int(scnt or 0)
            total_segments += sc
            summary = folder_map.get(fname)
            if summary is not None:
                summary.segment_count = sc

        # Sort named folders alphabetically (vi-friendly casefold), ungrouped last
        named_folders = sorted(
            (v for k, v in folder_map.items() if k is not None),
            key=lambda s: (s.name or "").lower(),
        )
        folders = named_folders
        if None in folder_map:
            folders.append(folder_map[None])

        # 3. Assigned vs unassigned file counts
        has_any_task_base = (
            select(Task.id)
            .where(Task.audio_id == base_sub.c.id, Task.type == "annotate")
            .exists()
        )
        assigned_files = int(
            self.db.execute(
                select(func.count(base_sub.c.id)).where(
                    or_(base_sub.c.assignee_id.is_not(None), has_any_task_base)
                )
            ).scalar_one()
            or 0
        )
        unassigned_files = max(0, total_files - assigned_files)

        # 4. Active jobs check (LIMIT 1 using ix_jobs_audio_step / ix_jobs_state)
        has_active_jobs = (
            self.db.execute(
                select(Job.id)
                .join(AudioFile, AudioFile.id == Job.audio_id)
                .where(
                    AudioFile.project_id == project_id,
                    Job.state.in_(("queued", "running")),
                )
                .limit(1)
            ).first()
            is not None
        )

        # 5. Segment done / unassigned counts without loading every segment row into RAM
        has_judgement = (
            select(AsrJudgement.id)
            .where(AsrJudgement.segment_id == Segment.id)
            .exists()
        )
        has_human_tr = (
            select(Transcript.id)
            .where(Transcript.segment_id == Segment.id, Transcript.source == "human")
            .exists()
        )
        raw_done_segments = int(
            self.db.execute(
                select(func.count(Segment.id))
                .join(base_sub, base_sub.c.id == Segment.audio_id)
                .where(
                    Segment.superseded.is_(False),
                    or_(
                        Segment.status.in_(("accepted", "approved", "discarded", "in_review")),
                        Segment.last_editor_id.is_not(None),
                        has_judgement,
                        has_human_tr,
                    ),
                )
            ).scalar_one()
            or 0
        )
        editing_segs = (
            self.db.execute(
                select(Segment)
                .join(base_sub, base_sub.c.id == Segment.audio_id)
                .where(Segment.superseded.is_(False), Segment.status == "editing")
            )
            .scalars()
            .all()
        )
        rework_count = len(compute_needs_rework_ids(self.db, list(editing_segs)))
        done_segments = max(0, raw_done_segments - rework_count)

        # Compute unassigned segments via task metadata only
        full_assigned_audio_ids: set[str] = set(
            self.db.execute(
                select(base_sub.c.id).where(base_sub.c.assignee_id.is_not(None))
            )
            .scalars()
            .all()
        )
        sliced_segs_by_audio: dict[str, set[str]] = {}
        task_meta = self.db.execute(
            select(Task.audio_id, Task.segment_ids).where(
                Task.project_id == project_id,
                Task.type == "annotate",
            )
        ).all()
        for t_aid, t_sids in task_meta:
            sids = list(t_sids or [])
            if not sids:
                full_assigned_audio_ids.add(t_aid)
            else:
                sliced_segs_by_audio.setdefault(t_aid, set()).update(sids)

        assigned_segments = 0
        if full_assigned_audio_ids:
            fa_list = list(full_assigned_audio_ids)
            for chunk in _chunked(fa_list):
                assigned_segments += int(
                    self.db.execute(
                        select(func.count(Segment.id))
                        .join(base_sub, base_sub.c.id == Segment.audio_id)
                        .where(
                            Segment.superseded.is_(False),
                            Segment.audio_id.in_(chunk),
                        )
                    ).scalar_one()
                    or 0
                )
        partial_audio_ids = [
            aid for aid in sliced_segs_by_audio if aid not in full_assigned_audio_ids
        ]
        for chunk in _chunked(partial_audio_ids):
            rows_p = self.db.execute(
                select(Segment.audio_id, Segment.id)
                .join(base_sub, base_sub.c.id == Segment.audio_id)
                .where(
                    Segment.superseded.is_(False),
                    Segment.audio_id.in_(chunk),
                )
            ).all()
            for aid, sid in rows_p:
                if sid in sliced_segs_by_audio.get(aid, ()):
                    assigned_segments += 1

        unassigned_segments = max(0, total_segments - assigned_segments)
        assigned_todo_segments = max(0, total_segments - unassigned_segments - done_segments)

        # 6. Filtered page count & slice
        filtered_stmt = self._build_audio_filter_stmt(
            project_id,
            folder_name=folder_name,
            status_filter=status_filter,
            q=q,
            assignee_id=assignee_id,
        )
        filtered_total = int(
            self.db.execute(
                select(func.count()).select_from(filtered_stmt.subquery())
            ).scalar_one()
            or 0
        )
        page_rows = list(
            self.db.execute(
                filtered_stmt.order_by(AudioFile.created_at.desc(), AudioFile.id.asc())
                .offset(max(0, offset))
                .limit(max(1, limit))
            )
            .scalars()
            .all()
        )
        items = self._to_detail_responses(page_rows, for_user_id=assignee_id)

        return AudioFilePageResponse(
            project_id=project_id,
            total=filtered_total,
            offset=max(0, offset),
            limit=max(1, limit),
            kpis=AudioPageKpis(
                total_files=total_files,
                pending_files=pending_files,
                failed_files=failed_files,
                assigned_files=assigned_files,
                unassigned_files=unassigned_files,
                total_segments=total_segments,
                done_segments=done_segments,
                unassigned_segments=unassigned_segments,
                assigned_todo_segments=assigned_todo_segments,
                has_active_jobs=has_active_jobs,
            ),
            folders=folders,
            items=items,
        )

    def list_project_audio(
        self,
        project_id: str,
        assignee_id: str | None = None,
    ) -> list[AudioFileDetailResponse]:
        self._require_project(project_id)
        stmt = select(AudioFile).where(AudioFile.project_id == project_id)
        task_audio_id_set: set[str] | None = None
        if assignee_id is not None:
            task_audio_ids = list(
                self.db.execute(
                    select(Task.audio_id).where(
                        Task.project_id == project_id,
                        Task.assignee_id == assignee_id,
                        Task.type == "annotate",
                    )
                )
                .scalars()
                .all()
            )
            if not task_audio_ids:
                stmt = stmt.where(AudioFile.assignee_id == assignee_id)
            elif len(task_audio_ids) <= _SQL_IN_CHUNK_SIZE:
                stmt = stmt.where(
                    or_(
                        AudioFile.assignee_id == assignee_id,
                        AudioFile.id.in_(task_audio_ids),
                    )
                )
            else:
                task_audio_id_set = set(task_audio_ids)
        stmt = stmt.order_by(AudioFile.created_at.desc())
        rows = list(self.db.execute(stmt).scalars().all())
        if task_audio_id_set is not None:
            rows = [r for r in rows if r.assignee_id == assignee_id or r.id in task_audio_id_set]
        return self._to_detail_responses(rows, for_user_id=assignee_id)

    def get_audio_detail(self, audio_id: str) -> AudioFileDetailResponse:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")
        return self._to_detail_response(audio)

    def delete_audio(self, audio_id: str, actor_id: str | None = None) -> DeleteAudioResponse:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")

        project_id = audio.project_id
        audio_name = audio.name
        audit_before = {
            "name": audio.name,
            "source": audio.source,
            "media_kind": audio.media_kind,
        }

        seg_ids = (
            self.db.execute(select(Segment.id).where(Segment.audio_id == audio_id)).scalars().all()
        )
        if seg_ids:
            for chunk in _chunked(seg_ids):
                self.db.execute(
                    delete(TranscriptDraft).where(TranscriptDraft.segment_id.in_(chunk))
                )
                self.db.execute(delete(Transcript).where(Transcript.segment_id.in_(chunk)))
                self.db.execute(delete(AsrJudgement).where(AsrJudgement.segment_id.in_(chunk)))
                self.db.execute(delete(Review).where(Review.segment_id.in_(chunk)))
                self.db.execute(
                    delete(SegmentLineage).where(
                        or_(
                            SegmentLineage.child_id.in_(chunk),
                            SegmentLineage.parent_id.in_(chunk),
                        )
                    )
                )
            self.db.execute(delete(Segment).where(Segment.audio_id == audio_id))

        self.db.execute(delete(OverlapRegion).where(OverlapRegion.audio_id == audio_id))
        self.db.execute(delete(FileSpeaker).where(FileSpeaker.audio_id == audio_id))
        self.db.execute(delete(Job).where(Job.audio_id == audio_id))
        self.db.execute(delete(Task).where(Task.audio_id == audio_id))
        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=project_id,
                entity="audio_file",
                entity_id=audio_id,
                action="delete",
                before=audit_before,
            )
        )
        self.db.delete(audio)
        self.db.commit()

        # Remove normalized local artifacts only (never touch DROPZONE_ROOT).
        storage_root = Path(self.settings.local_storage_root).resolve()
        target = (storage_root / "audio" / project_id / audio_id).resolve()
        if target.is_relative_to(storage_root) and target.exists():
            shutil.rmtree(target, ignore_errors=True)

        # Best-effort cleanup in MinIO audio bucket (never touch incoming bucket).
        try:
            self.storage.delete_prefix(
                self.settings.minio_bucket_audio, f"{project_id}/{audio_id}/"
            )
        except Exception:
            pass

        return DeleteAudioResponse(deleted=True, id=audio_id, name=audio_name)

    def delete_audio_batch(
        self,
        project_id: str,
        audio_ids: list[str],
        actor_id: str | None = None,
    ) -> BatchDeleteAudioResponse:
        self._require_project(project_id)
        unique_ids = list(dict.fromkeys(audio_ids))
        matched_ids: list[str] = []
        for chunk in _chunked(unique_ids):
            matched_ids.extend(
                self.db.execute(
                    select(AudioFile.id).where(
                        AudioFile.project_id == project_id,
                        AudioFile.id.in_(chunk),
                    )
                )
                .scalars()
                .all()
            )
        deleted_ids: list[str] = []
        for aid in matched_ids:
            self.delete_audio(aid, actor_id=actor_id)
            deleted_ids.append(aid)
        return BatchDeleteAudioResponse(deleted_count=len(deleted_ids), deleted_ids=deleted_ids)

    def assign_folder(
        self,
        project_id: str,
        body: AssignFolderRequest,
        actor_id: str | None = None,
    ) -> AssignFolderResponse:
        self._require_project(project_id)
        target_folder = _normalize_folder_name(body.folder_name)
        unique_ids = list(dict.fromkeys(body.audio_ids))
        rows: list[AudioFile] = []
        for chunk in _chunked(unique_ids):
            rows.extend(
                self.db.execute(
                    select(AudioFile).where(
                        AudioFile.project_id == project_id,
                        AudioFile.id.in_(chunk),
                    )
                )
                .scalars()
                .all()
            )
        updated_ids: list[str] = []
        for audio in rows:
            audio.folder_name = target_folder
            updated_ids.append(audio.id)
        if updated_ids:
            self.db.add(
                AuditLog(
                    user_id=actor_id,
                    project_id=project_id,
                    entity="folder",
                    entity_id=target_folder or "ungrouped",
                    action="folder:assign",
                    after={"folder_name": target_folder, "audio_count": len(updated_ids)},
                )
            )
            self.db.commit()
        return AssignFolderResponse(
            updated_count=len(updated_ids),
            folder_name=target_folder,
            audio_ids=updated_ids,
        )

    def rename_folder(
        self,
        project_id: str,
        body: RenameFolderRequest,
        actor_id: str | None = None,
    ) -> RenameFolderResponse:
        self._require_project(project_id)
        old_clean = _normalize_folder_name(body.old_name)
        if not old_clean:
            raise ValueError("Tên thư mục cũ không hợp lệ.")
        new_clean = _normalize_folder_name(body.new_name)
        rows = (
            self.db.execute(
                select(AudioFile).where(
                    AudioFile.project_id == project_id,
                    AudioFile.folder_name == old_clean,
                )
            )
            .scalars()
            .all()
        )
        for audio in rows:
            audio.folder_name = new_clean
        if rows:
            self.db.add(
                AuditLog(
                    user_id=actor_id,
                    project_id=project_id,
                    entity="folder",
                    entity_id=new_clean or old_clean,
                    action="folder:rename",
                    before={"folder_name": old_clean},
                    after={"folder_name": new_clean, "audio_count": len(rows)},
                )
            )
            self.db.commit()
        return RenameFolderResponse(
            old_name=old_clean,
            new_name=new_clean,
            updated_count=len(rows),
        )

    def upload_stream_file(
        self,
        project_id: str,
        filename: str,
        file_obj: BinaryIO,
        consent_ok: bool = True,
        folder_name: str | None = None,
        actor_id: str | None = None,
    ) -> AudioFileDetailResponse:
        """Stream an uploaded file directly to disk in 1 MiB chunks while computing SHA-256."""
        self._require_project(project_id)
        clean_name = Path(filename or "").name
        if not clean_name:
            raise ValueError("File rỗng hoặc tên file không hợp lệ.")
        if not is_supported_media(clean_name):
            raise ValueError(f"Định dạng không được hỗ trợ: {clean_name}")

        from voice_api.db.base import generate_id

        audio_id = generate_id()
        ext = Path(clean_name).suffix.lower()
        media_kind = classify_media_kind(clean_name)

        local_dir = (
            Path(self.settings.local_storage_root).resolve() / "audio" / project_id / audio_id
        )
        local_dir.mkdir(parents=True, exist_ok=True)
        local_file = local_dir / f"original{ext}"

        hasher = hashlib.sha256()
        total_bytes = 0
        try:
            file_obj.seek(0)
        except Exception:
            pass
        try:
            with local_file.open("wb") as out:
                while True:
                    chunk = file_obj.read(_HASH_CHUNK_SIZE)
                    if not chunk:
                        break
                    out.write(chunk)
                    hasher.update(chunk)
                    total_bytes += len(chunk)
        except Exception:
            shutil.rmtree(local_dir, ignore_errors=True)
            raise

        if total_bytes == 0:
            shutil.rmtree(local_dir, ignore_errors=True)
            raise ValueError("File rỗng hoặc tên file không hợp lệ.")

        content_hash = hasher.hexdigest()
        existing = self._find_duplicate(project_id, source_key=None, content_hash=content_hash)
        if existing is not None:
            shutil.rmtree(local_dir, ignore_errors=True)
            raise DuplicateMediaError(existing_id=existing.id, existing_name=existing.name)

        uri_original = f"local://audio/{project_id}/{audio_id}/original{ext}"
        try:
            if media_kind == "audio":
                uri_original = self.storage.upload_file(
                    local_file,
                    self.settings.minio_bucket_audio,
                    f"{project_id}/{audio_id}/original{ext}",
                )
        except Exception:
            # Keep local:// URI when MinIO is not running in local dev mode.
            pass

        audio = self._enqueue_audio(
            audio_id=audio_id,
            project_id=project_id,
            name=clean_name,
            uri_original=uri_original,
            source="upload",
            source_key=f"upload/{project_id}/{content_hash[:12]}_{clean_name}",
            content_hash=content_hash,
            media_kind=media_kind,
            original_ext=ext,
            consent_ok=consent_ok,
            folder_name=folder_name,
            actor_id=actor_id,
        )
        self.db.commit()
        return self._to_detail_response(audio)

    def upload_single_file(
        self,
        project_id: str,
        filename: str,
        content_bytes: bytes,
        consent_ok: bool = True,
        actor_id: str | None = None,
        folder_name: str | None = None,
    ) -> AudioFileDetailResponse:
        if not content_bytes:
            raise ValueError("File rỗng hoặc tên file không hợp lệ.")
        return self.upload_stream_file(
            project_id=project_id,
            filename=filename,
            file_obj=io.BytesIO(content_bytes),
            consent_ok=consent_ok,
            folder_name=folder_name,
            actor_id=actor_id,
        )

    def rerun_pipeline_step(
        self,
        audio_id: str,
        step: str,
        actor_id: str | None = None,
    ) -> AudioFileDetailResponse:
        if step not in PIPELINE_STEPS:
            raise ValueError(f"Bước pipeline không hợp lệ: {step}")
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")

        # Enforce v3 safety rule: never rerun VAD on an audio file with human edits.
        if step == "vad":
            has_human_edit = (
                self.db.execute(
                    select(Transcript.id)
                    .join(Segment, Transcript.segment_id == Segment.id)
                    .where(Segment.audio_id == audio_id, Transcript.source == "human")
                    .limit(1)
                ).scalar_one_or_none()
                is not None
            )
            if has_human_edit:
                raise VadRerunBlockedError(
                    "Không thể chạy lại bước cắt đoạn (VAD) trên file đã có người gán nhãn sửa."
                )

        jobs = {j.step: j for j in ensure_six_jobs(self.db, audio_id)}
        start_idx = PIPELINE_STEPS.index(step)
        for target_step in PIPELINE_STEPS[start_idx:]:
            job = jobs[target_step]
            job.state = "queued"
            job.error = None
            job.started_at = None
            job.finished_at = None
        audio.status = "pending"
        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=audio.project_id,
                entity="audio_file",
                entity_id=audio.id,
                action=f"pipeline_rerun:{step}",
            )
        )
        self.db.commit()
        return self._to_detail_response(audio)

    def retry_failed_pipeline(
        self,
        project_id: str,
        audio_ids: list[str] | None = None,
        actor_id: str | None = None,
    ) -> RetryFailedPipelineResponse:
        """Queue all (or selected) failed audio files in a project from their failed step."""
        self._require_project(project_id)
        if audio_ids:
            unique_ids = list(dict.fromkeys(audio_ids))
            failed_audios: list[AudioFile] = []
            for chunk in _chunked(unique_ids):
                failed_audios.extend(
                    self.db.execute(
                        select(AudioFile).where(
                            AudioFile.project_id == project_id,
                            AudioFile.status == "failed",
                            AudioFile.id.in_(chunk),
                        )
                    )
                    .scalars()
                    .all()
                )
        else:
            failed_audios = list(
                self.db.execute(
                    select(AudioFile).where(
                        AudioFile.project_id == project_id,
                        AudioFile.status == "failed",
                    )
                )
                .scalars()
                .all()
            )

        if not failed_audios:
            return RetryFailedPipelineResponse()

        failed_ids = [a.id for a in failed_audios]
        jobs_by_audio: dict[str, dict[str, Job]] = {aid: {} for aid in failed_ids}
        for chunk in _chunked(failed_ids):
            for job in self.db.execute(select(Job).where(Job.audio_id.in_(chunk))).scalars().all():
                jobs_by_audio.setdefault(job.audio_id, {})[job.step] = job

        human_edited_audio_ids: set[str] = set()
        for chunk in _chunked(failed_ids):
            rows = (
                self.db.execute(
                    select(Segment.audio_id)
                    .join(Transcript, Transcript.segment_id == Segment.id)
                    .where(Segment.audio_id.in_(chunk), Transcript.source == "human")
                    .distinct()
                )
                .scalars()
                .all()
            )
            human_edited_audio_ids.update(rows)

        retried_ids: list[str] = []
        skipped_count = 0
        pending_commit = 0
        vad_idx = PIPELINE_STEPS.index("vad")

        for audio in failed_audios:
            jmap = jobs_by_audio.get(audio.id, {})
            start_step = "normalize"
            for step in PIPELINE_STEPS:
                if step in jmap and jmap[step].state == "failed":
                    start_step = step
                    break
            start_idx = PIPELINE_STEPS.index(start_step)

            # Enforce v3 VAD rerun guard on files with human edits.
            if start_idx <= vad_idx and audio.id in human_edited_audio_ids:
                skipped_count += 1
                continue

            if len(jmap) < len(PIPELINE_STEPS):
                jmap = {j.step: j for j in ensure_six_jobs(self.db, audio.id)}
            for target_step in PIPELINE_STEPS[start_idx:]:
                job = jmap[target_step]
                job.state = "queued"
                job.error = None
                job.started_at = None
                job.finished_at = None
            audio.status = "pending"
            self.db.add(
                AuditLog(
                    user_id=actor_id,
                    project_id=project_id,
                    entity="audio_file",
                    entity_id=audio.id,
                    action=f"pipeline_retry_failed:{start_step}",
                )
            )
            retried_ids.append(audio.id)
            pending_commit += 1
            if pending_commit >= SYNC_COMMIT_BATCH_SIZE:
                self.db.commit()
                pending_commit = 0

        if pending_commit > 0:
            self.db.commit()

        return RetryFailedPipelineResponse(
            retried_count=len(retried_ids),
            skipped_count=skipped_count,
            audio_ids=retried_ids,
        )

    def sync_dropzone(
        self,
        project_id: str,
        subdir: str = "",
        dry_run: bool = False,
        consent_ok: bool = True,
        actor_id: str | None = None,
    ) -> IngestSyncResponse:
        if not self.settings.dropzone_enabled:
            raise DropzoneDisabledError("Drop-zone ingest is disabled by DROPZONE_ENABLED=false")
        self._require_project(project_id)

        root = Path(self.settings.dropzone_root)
        target_dir = _validate_safe_subpath(root, project_id, subdir)
        resp = IngestSyncResponse(source="dropzone", project_id=project_id)

        if not target_dir.exists():
            return resp

        resolved_root = root.resolve()
        queued_batch = 0
        for file_path in sorted(p for p in target_dir.rglob("*") if p.is_file()):
            resp.scanned += 1
            size = file_path.stat().st_size
            rel_posix = file_path.resolve().relative_to(resolved_root).as_posix()
            source_key = f"dropzone/{rel_posix}"
            ext = file_path.suffix.lower()

            if size == 0 or not is_supported_media(file_path):
                resp.skipped_unsupported += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=file_path.name,
                            source_key=source_key,
                            media_kind="unknown",
                            original_ext=ext,
                            size_bytes=size,
                            action="unsupported",
                            reason=(
                                "File rỗng (0 byte)"
                                if size == 0
                                else "Định dạng không hỗ trợ / file tạm"
                            ),
                        )
                    )
                continue

            dup_by_key = self._find_duplicate(project_id, source_key=source_key, content_hash=None)
            if dup_by_key is not None:
                resp.skipped_duplicate += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=file_path.name,
                            source_key=source_key,
                            media_kind=_safe_media_kind(file_path.name),
                            original_ext=ext,
                            size_bytes=size,
                            action="duplicate",
                            reason=f"Trùng source_key với {dup_by_key.name}",
                        )
                    )
                continue

            content_hash = _sha256_file(file_path)
            dup_by_hash = self._find_duplicate(
                project_id, source_key=None, content_hash=content_hash
            )
            if dup_by_hash is not None:
                resp.skipped_duplicate += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=file_path.name,
                            source_key=source_key,
                            media_kind=_safe_media_kind(file_path.name),
                            original_ext=ext,
                            size_bytes=size,
                            action="duplicate",
                            reason=f"Trùng nội dung SHA-256 với {dup_by_hash.name}",
                        )
                    )
                continue

            media_kind = classify_media_kind(file_path)
            if dry_run:
                resp.queued += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=file_path.name,
                            source_key=source_key,
                            media_kind=media_kind,
                            original_ext=ext,
                            size_bytes=size,
                            action="would_queue",
                            reason=(
                                "Sẽ tách audio & chạy 6 bước"
                                if media_kind == "video"
                                else "Sẽ thêm mới"
                            ),
                        )
                    )
                continue

            proj_rel = rel_posix.removeprefix(f"{project_id}/")
            inferred_folder = _normalize_folder_name(proj_rel) if "/" in proj_rel else None
            audio = self._enqueue_audio(
                project_id=project_id,
                name=file_path.name,
                uri_original=f"dropzone://{rel_posix}",
                source="dropzone",
                source_key=source_key,
                content_hash=content_hash,
                media_kind=media_kind,
                original_ext=ext,
                consent_ok=consent_ok,
                folder_name=inferred_folder,
                actor_id=actor_id,
            )
            resp.audio_ids.append(audio.id)
            resp.queued += 1
            queued_batch += 1
            if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                resp.items.append(
                    IngestItemPreview(
                        name=file_path.name,
                        source_key=source_key,
                        media_kind=media_kind,
                        original_ext=ext,
                        size_bytes=size,
                        action="queued",
                        reason=f"Đã xếp hàng (id: {audio.id[:8]})",
                    )
                )
            if queued_batch >= SYNC_COMMIT_BATCH_SIZE:
                self.db.commit()
                queued_batch = 0

        if not dry_run and queued_batch > 0:
            self.db.commit()
        return resp

    def sync_minio_incoming(
        self,
        project_id: str,
        prefix: str = "",
        dry_run: bool = False,
        consent_ok: bool = True,
        actor_id: str | None = None,
    ) -> IngestSyncResponse:
        self._require_project(project_id)
        bucket = self.settings.minio_bucket_incoming
        clean_prefix = prefix.strip().lstrip("/")
        full_prefix = f"{project_id}/{clean_prefix}" if clean_prefix else f"{project_id}/"
        resp = IngestSyncResponse(source="minio_sync", project_id=project_id)

        queued_batch = 0
        for obj in self.storage.list_objects(bucket=bucket, prefix=full_prefix):
            key = obj.get("key", "")
            size = int(obj.get("size", 0))
            if not key or key.endswith("/"):
                continue
            resp.scanned += 1
            filename = Path(key).name
            source_key = f"{bucket}/{key}"
            ext = Path(filename).suffix.lower()

            if size == 0 or not is_supported_media(filename):
                resp.skipped_unsupported += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=filename,
                            source_key=source_key,
                            media_kind="unknown",
                            original_ext=ext,
                            size_bytes=size,
                            action="unsupported",
                            reason="Object rỗng hoặc định dạng không hỗ trợ",
                        )
                    )
                continue

            etag = str(obj.get("etag", "")).strip('"') or None
            dup = self._find_duplicate(project_id, source_key=source_key, content_hash=etag)
            if dup is not None:
                resp.skipped_duplicate += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=filename,
                            source_key=source_key,
                            media_kind=_safe_media_kind(filename),
                            original_ext=ext,
                            size_bytes=size,
                            action="duplicate",
                            reason=f"Đã nhập trước đó ({dup.name})",
                        )
                    )
                continue

            media_kind = classify_media_kind(filename)
            if dry_run:
                resp.queued += 1
                if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                    resp.items.append(
                        IngestItemPreview(
                            name=filename,
                            source_key=source_key,
                            media_kind=media_kind,
                            original_ext=ext,
                            size_bytes=size,
                            action="would_queue",
                            reason="Sẵn sàng nhập từ MinIO",
                        )
                    )
                continue

            obj_rel = key.removeprefix(f"{project_id}/")
            inferred_folder = _normalize_folder_name(obj_rel) if "/" in obj_rel else None
            audio = self._enqueue_audio(
                project_id=project_id,
                name=filename,
                uri_original=f"s3://{bucket}/{key}",
                source="minio_sync",
                source_key=source_key,
                content_hash=etag,
                media_kind=media_kind,
                original_ext=ext,
                consent_ok=consent_ok,
                folder_name=inferred_folder,
                actor_id=actor_id,
            )
            resp.audio_ids.append(audio.id)
            resp.queued += 1
            queued_batch += 1
            if len(resp.items) < MAX_SYNC_PREVIEW_ITEMS:
                resp.items.append(
                    IngestItemPreview(
                        name=filename,
                        source_key=source_key,
                        media_kind=media_kind,
                        original_ext=ext,
                        size_bytes=size,
                        action="queued",
                        reason=f"Đã xếp hàng (id: {audio.id[:8]})",
                    )
                )
            if queued_batch >= SYNC_COMMIT_BATCH_SIZE:
                self.db.commit()
                queued_batch = 0

        if not dry_run and queued_batch > 0:
            self.db.commit()
        return resp

    def handle_minio_webhook(self, payload: dict[str, Any]) -> IngestSyncResponse:
        records = payload.get("Records", [])
        incoming_bucket = self.settings.minio_bucket_incoming
        resp = IngestSyncResponse(source="minio_webhook", project_id="*")

        for record in records:
            s3_info = record.get("s3", {})
            bucket = str(s3_info.get("bucket", {}).get("name", ""))
            if bucket != incoming_bucket:
                continue

            obj_info = s3_info.get("object", {})
            raw_key = str(obj_info.get("key", ""))
            key = unquote_plus(raw_key)
            size = int(obj_info.get("size", 0))
            etag = str(obj_info.get("eTag") or obj_info.get("etag") or "").strip('"') or None

            if not key or key.endswith("/") or "/" not in key:
                resp.errors.append(f"Ignored key without <project_id>/ prefix: {key!r}")
                continue

            resp.scanned += 1
            project_id, _rest = key.split("/", 1)
            filename = Path(key).name
            source_key = f"{bucket}/{key}"
            ext = Path(filename).suffix.lower()

            if size == 0 or not is_supported_media(filename):
                resp.skipped_unsupported += 1
                resp.items.append(
                    IngestItemPreview(
                        name=filename,
                        source_key=source_key,
                        media_kind="unknown",
                        original_ext=ext,
                        size_bytes=size,
                        action="unsupported",
                        reason="Object rỗng hoặc định dạng không hỗ trợ",
                    )
                )
                continue

            if self.db.get(Project, project_id) is None:
                resp.errors.append(f"Project not found for key {key!r}: {project_id}")
                continue

            dup = self._find_duplicate(project_id, source_key=source_key, content_hash=etag)
            if dup is not None:
                resp.skipped_duplicate += 1
                resp.items.append(
                    IngestItemPreview(
                        name=filename,
                        source_key=source_key,
                        media_kind=_safe_media_kind(filename),
                        original_ext=ext,
                        size_bytes=size,
                        action="duplicate",
                        reason="Webhook trùng lặp (idempotent)",
                    )
                )
                continue

            media_kind = classify_media_kind(filename)
            inferred_folder = _normalize_folder_name(_rest) if "/" in _rest else None
            audio = self._enqueue_audio(
                project_id=project_id,
                name=filename,
                uri_original=f"s3://{bucket}/{key}",
                source="minio_webhook",
                source_key=source_key,
                content_hash=etag,
                media_kind=media_kind,
                original_ext=ext,
                consent_ok=True,
                folder_name=inferred_folder,
            )
            resp.audio_ids.append(audio.id)
            resp.queued += 1
            resp.items.append(
                IngestItemPreview(
                    name=filename,
                    source_key=source_key,
                    media_kind=media_kind,
                    original_ext=ext,
                    size_bytes=size,
                    action="queued",
                    reason=f"Đã xếp hàng qua webhook (id: {audio.id[:8]})",
                )
            )

        if resp.queued > 0:
            self.db.commit()
        return resp
