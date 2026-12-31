"""Real workspace services: live project statistics, media streaming, labeling, and admin views."""

from __future__ import annotations

import json
import shutil
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from vn_voice_shared.text_norm import (
    compute_wer,
    normalize_vietnamese_text,
    resolve_correct_verdict_text,
)

from voice_api.core.config import Settings
from voice_api.core.security import create_resource_token
from voice_api.db.base import UtcDatetime, ensure_utc, utc_now
from voice_api.db.models import (
    AsrJudgement,
    AudioFile,
    AuditLog,
    FileSpeaker,
    Job,
    Project,
    Review,
    Segment,
    Task,
    Transcript,
    User,
)
from voice_api.services.ingest import (
    AudioNotFoundError,
    ProjectNotFoundError,
    SegmentDetailResponse,
    _chunked,
    compute_needs_rework_ids,
)
from voice_api.services.pipeline_runner import (
    PIPELINE_STEPS,
    _resolve_local_path,
    _resolve_local_wav_16k,
    compute_wav_peaks,
)
from voice_api.services.reviews import ReviewerAssignmentBrief, ReviewService
from voice_api.services.storage import MinioStorageService

_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)


class SegmentNotFoundError(LookupError):
    """Raised when the target segment does not exist."""


class SpeakerNotFoundError(LookupError):
    """Raised when the target speaker does not exist."""


class VersionConflictError(RuntimeError):
    """Raised on optimistic locking mismatch (`segments.version`)."""


class SubmitBlockedError(RuntimeError):
    """Raised when trying to submit an audio file with unjudged segments."""


class SegmentLockedError(RuntimeError):
    """Raised when attempting to edit a segment already approved and locked by a reviewer."""


class FileStatsSummary(BaseModel):
    total: int = 0
    audio_count: int = 0
    video_count: int = 0
    total_duration_s: float = 0.0
    total_duration_hours: float = 0.0
    by_status: dict[str, int] = Field(default_factory=dict)


class SegmentStatsSummary(BaseModel):
    total: int = 0
    total_speech_s: float = 0.0
    avg_duration_s: float = 0.0
    with_asr_text: int = 0
    empty_asr_text: int = 0
    with_human_edit: int = 0
    labeled_count: int = 0
    by_priority: dict[str, int] = Field(default_factory=dict)
    by_status: dict[str, int] = Field(default_factory=dict)


class AsrErrorBreakdownItem(BaseModel):
    error_type: str
    count: int
    pct: float


class AsrEvalSummary(BaseModel):
    judged_count: int = 0
    correct_count: int = 0
    incorrect_count: int = 0
    accuracy_pct: float | None = None
    avg_wer: float | None = None
    error_breakdown: list[AsrErrorBreakdownItem] = Field(default_factory=list)


class PipelineStepStat(BaseModel):
    step: str
    succeeded: int = 0
    running: int = 0
    queued: int = 0
    failed: int = 0
    not_ready: int = 0
    skipped: int = 0
    avg_duration_ms: int | None = None


class RecentAudioSummary(BaseModel):
    id: str
    name: str
    media_kind: str
    source: str
    status: str
    duration_s: float | None = None
    segment_count: int = 0
    created_at: UtcDatetime | None = None


class ProjectStatsResponse(BaseModel):
    project_id: str
    project_name: str
    files: FileStatsSummary
    segments: SegmentStatsSummary
    asr_eval: AsrEvalSummary
    speakers_count: int = 0
    pipeline: list[PipelineStepStat] = Field(default_factory=list)
    recent_files: list[RecentAudioSummary] = Field(default_factory=list)


class AudioMediaResponse(BaseModel):
    audio_url: str
    peaks_url: str
    expires_in_s: int = 900
    duration_s: float | None = None
    sample_rate: int | None = None
    channels: int = 1


class SegmentPatchRequest(BaseModel):
    tags: list[str] | None = None
    note: str | None = None
    status: Literal["pending", "todo", "editing", "discarded"] | None = None
    start_ms: int | None = Field(default=None, ge=0)
    end_ms: int | None = Field(default=None, ge=0)
    work_ms: int = Field(default=0, ge=0)
    version: int | None = None
    auto_submit: bool = False


class TranscriptSaveRequest(BaseModel):
    text: str
    text_spoken: str | None = None
    version: int
    work_ms: int = Field(default=0, ge=0)


class VerdictRequest(BaseModel):
    verdict: Literal["correct", "incorrect"]
    error_types: list[str] = Field(default_factory=list)
    text: str | None = None
    text_spoken: str | None = None
    version: int
    work_ms: int = Field(default=0, ge=0)
    auto_submit: bool = False


class SpeakerRolePatchRequest(BaseModel):
    role: str | None = None


class ProjectUpdateRequest(BaseModel):
    name: str | None = None
    purposes: list[str] | None = None
    label_schema: dict[str, Any] | None = None
    cut_params: dict[str, Any] | None = None
    review_sampling: dict[str, Any] | None = None
    model_config_data: dict[str, Any] | None = Field(default=None, alias="model_config")
    guideline_url: str | None = None

    model_config = {"populate_by_name": True}


class ModelRuntimeStatus(BaseModel):
    key: str
    kind: str
    name: str
    status: Literal["ready", "not_ready", "missing"]
    detail: str


class AuditLogEntry(BaseModel):
    id: str
    project_id: str | None = None
    user_id: str | None = None
    user_email: str | None = None
    user_name: str | None = None
    entity: str
    entity_id: str
    action: str
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    at: UtcDatetime | None = None


class UserProjectMembershipSummary(BaseModel):
    project_id: str
    project_name: str
    role: str


class UserSummary(BaseModel):
    id: str
    email: str
    full_name: str
    is_super_admin: bool
    active: bool
    created_at: UtcDatetime | None = None
    memberships: list[UserProjectMembershipSummary] = Field(default_factory=list)


class SubmitAudioResponse(BaseModel):
    id: str
    status: str
    accepted_segments: int
    in_review_segments: int = 0
    discarded_segments: int
    assigned_reviewers: list[ReviewerAssignmentBrief] = Field(default_factory=list)


def _parse_s3_uri(uri: str) -> tuple[str, str] | None:
    if not uri.startswith("s3://"):
        return None
    rest = uri.removeprefix("s3://")
    if "/" not in rest:
        return None
    bucket, key = rest.split("/", 1)
    return bucket, key


class WorkspaceService:
    def __init__(self, db: Session, storage: MinioStorageService, settings: Settings) -> None:
        self.db = db
        self.storage = storage
        self.settings = settings

    def _require_project(self, project_id: str) -> Project:
        project = self.db.get(Project, project_id)
        if project is None:
            raise ProjectNotFoundError(f"Project not found: {project_id}")
        return project

    def _segment_to_detail(self, seg: Segment) -> SegmentDetailResponse:
        speaker = self.db.get(FileSpeaker, seg.file_speaker_id) if seg.file_speaker_id else None
        trs = (
            self.db.execute(
                select(Transcript)
                .where(Transcript.segment_id == seg.id)
                .order_by(Transcript.created_at.desc())
            )
            .scalars()
            .all()
        )
        asr_tr = next((t for t in trs if t.source == "asr"), None)
        llm_tr = next((t for t in trs if t.source == "llm"), None)
        cur_tr = next((t for t in trs if t.id == seg.current_transcript_id), None) or asr_tr
        judgement = (
            self.db.execute(
                select(AsrJudgement)
                .where(AsrJudgement.segment_id == seg.id)
                .order_by(AsrJudgement.created_at.desc())
                .limit(1)
            ).scalar_one_or_none()
        )
        ordered_ids = (
            self.db.execute(
                select(Segment.id)
                .where(Segment.audio_id == seg.audio_id, Segment.superseded.is_(False))
                .order_by(Segment.start_ms.asc(), Segment.id.asc())
            )
            .scalars()
            .all()
        )
        seg_index = next((idx for idx, sid in enumerate(ordered_ids, start=1) if sid == seg.id), 0)
        latest_rev = (
            self.db.execute(
                select(Review)
                .where(Review.segment_id == seg.id)
                .order_by(Review.created_at.desc(), Review.id.desc())
                .limit(1)
            ).scalar_one_or_none()
        )
        lr_user = self.db.get(User, latest_rev.reviewer_id) if latest_rev else None
        needs_rework = seg.id in compute_needs_rework_ids(self.db, [seg])
        return SegmentDetailResponse(
            id=seg.id,
            audio_id=seg.audio_id,
            seg_index=seg_index,
            channel=seg.channel,
            speaker_local=speaker.local_label if speaker else None,
            role=speaker.role if speaker else None,
            vad_start_ms=seg.vad_start_ms,
            vad_end_ms=seg.vad_end_ms,
            start_ms=seg.start_ms,
            end_ms=seg.end_ms,
            status=seg.status,
            priority=seg.priority,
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
            latest_review_decision=latest_rev.decision if latest_rev else None,
            latest_review_reason=latest_rev.reason if latest_rev else None,
            latest_reviewer_name=(lr_user.full_name or lr_user.email)
            if lr_user
            else (latest_rev.reviewer_id if latest_rev else None),
            latest_reviewed_at=ensure_utc(latest_rev.created_at) if latest_rev else None,
            needs_rework=needs_rework,
        )

    def get_project_stats(
        self,
        project_id: str,
        assignee_id: str | None = None,
    ) -> ProjectStatsResponse:
        project = self._require_project(project_id)
        audios_stmt = select(AudioFile).where(AudioFile.project_id == project_id)
        my_tasks_by_audio: dict[str, list[Task]] = {}
        task_audio_id_set: set[str] | None = None
        if assignee_id is not None:
            my_tasks = (
                self.db.execute(
                    select(Task).where(
                        Task.project_id == project_id,
                        Task.assignee_id == assignee_id,
                        Task.type == "annotate",
                    )
                )
                .scalars()
                .all()
            )
            for t in my_tasks:
                my_tasks_by_audio.setdefault(t.audio_id, []).append(t)
            task_audio_ids = list(my_tasks_by_audio.keys())
            if not task_audio_ids:
                audios_stmt = audios_stmt.where(AudioFile.assignee_id == assignee_id)
            elif len(task_audio_ids) <= 400:
                audios_stmt = audios_stmt.where(
                    (AudioFile.assignee_id == assignee_id) | AudioFile.id.in_(task_audio_ids)
                )
            else:
                task_audio_id_set = set(task_audio_ids)
        audios = list(
            self.db.execute(audios_stmt.order_by(AudioFile.created_at.desc())).scalars().all()
        )
        if task_audio_id_set is not None:
            audios = [
                a for a in audios if a.assignee_id == assignee_id or a.id in task_audio_id_set
            ]
        audio_ids = [a.id for a in audios]
        total_duration_s = round(sum(float(a.duration_s or 0.0) for a in audios), 3)
        file_status_counts = Counter(a.status for a in audios)
        audio_count = sum(1 for a in audios if a.media_kind != "video")
        video_count = sum(1 for a in audios if a.media_kind == "video")

        jobs: list[Job] = []
        segs: list[Segment] = []
        speakers_count = 0
        if audio_ids:
            for chunk in _chunked(audio_ids):
                jobs.extend(
                    self.db.execute(select(Job).where(Job.audio_id.in_(chunk))).scalars().all()
                )
            for chunk in _chunked(audio_ids):
                segs.extend(
                    self.db.execute(
                        select(Segment).where(
                            Segment.audio_id.in_(chunk), Segment.superseded.is_(False)
                        )
                    )
                    .scalars()
                    .all()
                )
            if assignee_id is not None:
                audio_by_id = {a.id: a for a in audios}
                filtered_segs: list[Segment] = []
                for s in segs:
                    a = audio_by_id.get(s.audio_id)
                    a_tasks = my_tasks_by_audio.get(s.audio_id, [])
                    if (a and a.assignee_id == assignee_id and not a_tasks) or any(
                        not (t.segment_ids or []) for t in a_tasks
                    ):
                        filtered_segs.append(s)
                    elif any(s.id in (t.segment_ids or []) for t in a_tasks):
                        filtered_segs.append(s)
                segs = filtered_segs
            for chunk in _chunked(audio_ids):
                speakers_count += len(
                    self.db.execute(
                        select(FileSpeaker.id).where(FileSpeaker.audio_id.in_(chunk))
                    )
                    .scalars()
                    .all()
                )

        seg_ids = [s.id for s in segs]
        seg_count_by_audio = Counter(s.audio_id for s in segs)
        total_speech_s = round(
            sum(max(0, s.end_ms - s.start_ms) for s in segs) / 1000.0, 3
        )
        avg_duration_s = round(total_speech_s / len(segs), 3) if segs else 0.0
        priority_counts = Counter(s.priority for s in segs)
        seg_status_counts = Counter(s.status for s in segs)

        asr_texts: dict[str, str] = {}
        human_edit_seg_ids: set[str] = set()
        latest_judgements: dict[str, AsrJudgement] = {}

        if seg_ids:
            trs: list[Transcript] = []
            for chunk in _chunked(seg_ids):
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
                if tr.source == "asr" and tr.segment_id not in asr_texts:
                    asr_texts[tr.segment_id] = tr.text
                if tr.source == "human":
                    human_edit_seg_ids.add(tr.segment_id)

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
                key=lambda j: ensure_utc(j.created_at) or _EPOCH_UTC,
                reverse=True,
            )
            for j in judgements:
                latest_judgements.setdefault(j.segment_id, j)

        with_asr_text = sum(1 for sid in seg_ids if asr_texts.get(sid, "").strip())
        empty_asr_text = len(seg_ids) - with_asr_text
        labeled_count = sum(
            1
            for s in segs
            if s.id in latest_judgements or s.status in {"accepted", "approved", "discarded"}
        )

        judged_list = list(latest_judgements.values())
        judged_count = len(judged_list)
        correct_count = sum(1 for j in judged_list if j.verdict == "correct")
        incorrect_count = sum(1 for j in judged_list if j.verdict == "incorrect")
        accuracy_pct = (
            round((correct_count / judged_count) * 100.0, 1) if judged_count > 0 else None
        )
        wer_values = [j.wer_vs_final for j in judged_list if j.wer_vs_final is not None]
        avg_wer = (
            round(sum(wer_values) / len(wer_values), 4) if wer_values else None
        )
        error_counter: Counter[str] = Counter()
        for j in judged_list:
            if j.verdict == "incorrect":
                for et in j.error_types or []:
                    error_counter[et] += 1
        total_err_tags = sum(error_counter.values())
        error_breakdown = [
            AsrErrorBreakdownItem(
                error_type=et,
                count=cnt,
                pct=round((cnt / total_err_tags) * 100.0, 1) if total_err_tags > 0 else 0.0,
            )
            for et, cnt in error_counter.most_common()
        ]

        # Pipeline stats per step
        pipeline_stats: list[PipelineStepStat] = []
        jobs_by_step: dict[str, list[Job]] = {step: [] for step in PIPELINE_STEPS}
        for job in jobs:
            jobs_by_step.setdefault(job.step, []).append(job)

        for step in PIPELINE_STEPS:
            step_jobs = jobs_by_step.get(step, [])
            st_counts = Counter(j.state for j in step_jobs)
            durations = [
                max(0, int((j.finished_at - j.started_at).total_seconds() * 1000))
                for j in step_jobs
                if j.started_at and j.finished_at and j.state == "succeeded"
            ]
            avg_ms = int(sum(durations) / len(durations)) if durations else None
            pipeline_stats.append(
                PipelineStepStat(
                    step=step,
                    succeeded=st_counts["succeeded"],
                    running=st_counts["running"],
                    queued=st_counts["queued"],
                    failed=st_counts["failed"],
                    not_ready=st_counts["not_ready"],
                    skipped=st_counts["skipped"],
                    avg_duration_ms=avg_ms,
                )
            )

        recent_files = [
            RecentAudioSummary(
                id=a.id,
                name=a.name,
                media_kind=a.media_kind,
                source=a.source,
                status=a.status,
                duration_s=a.duration_s,
                segment_count=seg_count_by_audio[a.id],
                created_at=a.created_at,
            )
            for a in audios[:8]
        ]

        return ProjectStatsResponse(
            project_id=project.id,
            project_name=project.name,
            files=FileStatsSummary(
                total=len(audios),
                audio_count=audio_count,
                video_count=video_count,
                total_duration_s=total_duration_s,
                total_duration_hours=round(total_duration_s / 3600.0, 3),
                by_status=dict(file_status_counts),
            ),
            segments=SegmentStatsSummary(
                total=len(segs),
                total_speech_s=total_speech_s,
                avg_duration_s=avg_duration_s,
                with_asr_text=with_asr_text,
                empty_asr_text=empty_asr_text,
                with_human_edit=len(human_edit_seg_ids),
                labeled_count=labeled_count,
                by_priority={
                    "red": priority_counts["red"],
                    "yellow": priority_counts["yellow"],
                    "green": priority_counts["green"],
                },
                by_status=dict(seg_status_counts),
            ),
            asr_eval=AsrEvalSummary(
                judged_count=judged_count,
                correct_count=correct_count,
                incorrect_count=incorrect_count,
                accuracy_pct=accuracy_pct,
                avg_wer=avg_wer,
                error_breakdown=error_breakdown,
            ),
            speakers_count=speakers_count,
            pipeline=pipeline_stats,
            recent_files=recent_files,
        )

    def resolve_audio_media_paths(
        self, audio_id: str
    ) -> tuple[AudioFile, Path | None, Path | None]:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")

        wav_candidates = _resolve_local_wav_16k(
            audio.id, audio.project_id, list(audio.uri_16k or []), self.settings
        )
        wav_path: Path | None = wav_candidates[0] if wav_candidates else None
        if wav_path is None:
            orig_path = _resolve_local_path(audio.uri_original, self.settings)
            if orig_path is not None and orig_path.exists():
                wav_path = orig_path

        out_dir = (
            Path(self.settings.local_storage_root).resolve()
            / "audio"
            / audio.project_id
            / audio.id
        )
        peaks_path = out_dir / "peaks.json"
        if not peaks_path.exists() and audio.uri_peaks:
            candidate = _resolve_local_path(audio.uri_peaks, self.settings)
            if candidate is not None and candidate.exists():
                peaks_path = candidate

        if not peaks_path.exists() and wav_path is not None and wav_path.suffix.lower() == ".wav":
            try:
                peaks = compute_wav_peaks(wav_path)
                out_dir.mkdir(parents=True, exist_ok=True)
                peaks_path = out_dir / "peaks.json"
                peaks_path.write_text(
                    json.dumps({"peaks": peaks, "duration_s": audio.duration_s or 0.0}),
                    encoding="utf-8",
                )
            except Exception:
                peaks_path = Path("__missing__")

        return audio, wav_path, peaks_path if peaks_path.exists() else None

    def get_audio_media_info(
        self,
        audio_id: str,
        user_id: str | None = None,
    ) -> AudioMediaResponse:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")

        ttl = self.settings.presigned_url_ttl_seconds
        media_qs = ""
        if user_id:
            tok = create_resource_token(user_id, f"audio:{audio_id}", self.settings, ttl)
            media_qs = f"?token={tok}"

        first_16k = audio.uri_16k[0] if audio.uri_16k else ""
        s3_audio = _parse_s3_uri(first_16k)
        s3_peaks = _parse_s3_uri(audio.uri_peaks or "")

        if s3_audio and self.storage.is_reachable():
            audio_url = self.storage.generate_presigned_get(s3_audio[0], s3_audio[1], ttl)
            peaks_url = (
                self.storage.generate_presigned_get(s3_peaks[0], s3_peaks[1], ttl)
                if s3_peaks
                else f"{self.settings.api_prefix}/audio/{audio_id}/peaks{media_qs}"
            )
            return AudioMediaResponse(
                audio_url=audio_url,
                peaks_url=peaks_url,
                expires_in_s=ttl,
                duration_s=audio.duration_s,
                sample_rate=audio.sample_rate,
                channels=audio.channels or 1,
            )

        return AudioMediaResponse(
            audio_url=f"{self.settings.api_prefix}/audio/{audio_id}/stream{media_qs}",
            peaks_url=f"{self.settings.api_prefix}/audio/{audio_id}/peaks{media_qs}",
            expires_in_s=ttl,
            duration_s=audio.duration_s,
            sample_rate=audio.sample_rate,
            channels=audio.channels or 1,
        )

    def _sync_after_segment_submit(self, audio: AudioFile) -> None:
        """Synchronize annotate/review Task states and AudioFile status after segment submit."""
        all_segs = (
            self.db.execute(
                select(Segment).where(
                    Segment.audio_id == audio.id,
                    Segment.superseded.is_(False),
                )
            )
            .scalars()
            .all()
        )
        needs_rework_ids = compute_needs_rework_ids(self.db, list(all_segs))
        submitted_ids = {
            s.id
            for s in all_segs
            if s.status in {"accepted", "approved", "in_review", "discarded"}
            and s.id not in needs_rework_ids
        }
        all_seg_ids = [s.id for s in all_segs]
        annotate_tasks = (
            self.db.execute(
                select(Task).where(
                    Task.audio_id == audio.id,
                    Task.type == "annotate",
                )
            )
            .scalars()
            .all()
        )
        for task in annotate_tasks:
            effective_ids = list(task.segment_ids or []) or all_seg_ids
            task.state = (
                "done"
                if effective_ids and all(sid in submitted_ids for sid in effective_ids)
                else "todo"
            )
        ReviewService(self.db)._sync_review_tasks_and_audio_status(audio, all_segs=list(all_segs))
        if audio.status == "done" and audio.submitted_at is None:
            audio.submitted_at = utc_now()

    def _ensure_rework_review_task(
        self,
        audio: AudioFile,
        seg: Segment,
        actor_id: str | None,
        fallback_reviewer_id: str | None,
    ) -> None:
        """Ensure a reworked segment returning to in_review is attached to a review task."""
        review_tasks = (
            self.db.execute(
                select(Task).where(
                    Task.audio_id == audio.id,
                    Task.type == "review",
                )
            )
            .scalars()
            .all()
        )
        if any(seg.id in (t.segment_ids or []) for t in review_tasks):
            return

        if fallback_reviewer_id and fallback_reviewer_id != actor_id:
            existing = next(
                (t for t in review_tasks if t.assignee_id == fallback_reviewer_id),
                None,
            )
            if existing is not None:
                ids = list(existing.segment_ids or [])
                if seg.id not in ids:
                    ids.append(seg.id)
                    existing.segment_ids = ids
                existing.state = "todo"
            else:
                self.db.add(
                    Task(
                        project_id=audio.project_id,
                        audio_id=audio.id,
                        type="review",
                        assignee_id=fallback_reviewer_id,
                        segment_ids=[seg.id],
                        state="todo",
                    )
                )
            return

        rev_svc = ReviewService(self.db)
        eligible = rev_svc._get_eligible_reviewers(audio.project_id, actor_id)
        if eligible:
            _, seg_index_map = rev_svc._ordered_audio_segments(audio.id)
            rev_svc._assign_review_segments_fairly(
                project_id=audio.project_id,
                audio_id=audio.id,
                segments=[seg],
                candidates=eligible,
                seg_index_map=seg_index_map,
            )

    def update_segment(
        self,
        segment_id: str,
        payload: SegmentPatchRequest,
        actor_id: str | None = None,
    ) -> SegmentDetailResponse:
        seg = self.db.get(Segment, segment_id)
        if seg is None:
            raise SegmentNotFoundError(f"Segment not found: {segment_id}")
        if seg.status == "approved":
            raise SegmentLockedError(
                "Đoạn này đã được Reviewer duyệt và khóa. Cần Admin mở khóa mới sửa được."
            )
        if payload.version is not None and payload.version != seg.version:
            raise VersionConflictError(
                f"Xung đột phiên bản đoạn {segment_id}: client v{payload.version} "
                f"!= server v{seg.version}. Hãy tải lại."
            )

        audio = self.db.get(AudioFile, seg.audio_id)
        before = {"status": seg.status, "tags": list(seg.tags or []), "note": seg.note}
        if payload.tags is not None:
            seg.tags = payload.tags
        if payload.note is not None:
            seg.note = payload.note
        if payload.status is not None:
            seg.status = payload.status
        if payload.start_ms is not None:
            seg.start_ms = payload.start_ms
        if payload.end_ms is not None:
            seg.end_ms = max(seg.start_ms, payload.end_ms)
        if payload.work_ms:
            seg.work_ms = int(seg.work_ms or 0) + payload.work_ms
        if actor_id:
            seg.last_editor_id = actor_id
        seg.version = int(seg.version or 1) + 1

        if payload.auto_submit and seg.status == "discarded" and audio is not None:
            self._sync_after_segment_submit(audio)

        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=audio.project_id if audio else None,
                entity="segment",
                entity_id=seg.id,
                action="update",
                before=before,
                after={"status": seg.status, "tags": list(seg.tags or []), "note": seg.note},
            )
        )
        self.db.commit()
        return self._segment_to_detail(seg)

    def save_transcript(
        self,
        segment_id: str,
        payload: TranscriptSaveRequest,
        actor_id: str | None = None,
    ) -> SegmentDetailResponse:
        seg = self.db.get(Segment, segment_id)
        if seg is None:
            raise SegmentNotFoundError(f"Segment not found: {segment_id}")
        if seg.status == "approved":
            raise SegmentLockedError(
                "Đoạn này đã được Reviewer duyệt và khóa. Cần Admin mở khóa mới sửa được."
            )
        if payload.version != seg.version:
            raise VersionConflictError(
                f"Xung đột phiên bản đoạn {segment_id}: client v{payload.version} "
                f"!= server v{seg.version}. Hãy tải lại."
            )

        audio = self.db.get(AudioFile, seg.audio_id)
        tr = Transcript(
            segment_id=seg.id,
            source="human",
            text=payload.text,
            text_spoken=payload.text_spoken or normalize_vietnamese_text(payload.text),
            words=[],
            aligned_by="manual",
            created_by=actor_id,
        )
        self.db.add(tr)
        self.db.flush()
        seg.current_transcript_id = tr.id
        if seg.status not in {"accepted", "in_review"}:
            seg.status = "editing"
        if actor_id:
            seg.last_editor_id = actor_id
        seg.work_ms = int(seg.work_ms or 0) + payload.work_ms
        seg.version = int(seg.version or 1) + 1

        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=audio.project_id if audio else None,
                entity="segment",
                entity_id=seg.id,
                action="save_transcript",
                after={"transcript_id": tr.id, "length": len(payload.text)},
            )
        )
        self.db.commit()
        return self._segment_to_detail(seg)

    def record_verdict(
        self,
        segment_id: str,
        payload: VerdictRequest,
        actor_id: str | None = None,
    ) -> SegmentDetailResponse:
        seg = self.db.get(Segment, segment_id)
        if seg is None:
            raise SegmentNotFoundError(f"Segment not found: {segment_id}")
        if seg.status == "approved":
            raise SegmentLockedError(
                "Đoạn này đã được Reviewer duyệt và khóa. Cần Admin mở khóa mới sửa được."
            )
        if payload.version != seg.version:
            raise VersionConflictError(
                f"Xung đột phiên bản đoạn {segment_id}: client v{payload.version} "
                f"!= server v{seg.version}. Hãy tải lại."
            )

        trs = (
            self.db.execute(
                select(Transcript)
                .where(Transcript.segment_id == seg.id)
                .order_by(Transcript.created_at.desc())
            )
            .scalars()
            .all()
        )
        asr_tr = next((t for t in trs if t.source == "asr"), None)
        llm_tr = next((t for t in trs if t.source == "llm"), None)
        cur_tr = next((t for t in trs if t.id == seg.current_transcript_id), None) or asr_tr
        asr_text = asr_tr.text if asr_tr else ""
        llm_text = llm_tr.text if llm_tr else None

        if payload.verdict == "correct":
            final_text = resolve_correct_verdict_text(asr_text, llm_text)
            error_types: list[str] = []
            wer = 0.0
        else:
            final_text = (payload.text if payload.text is not None else asr_text).strip()
            error_types = list(dict.fromkeys(payload.error_types))
            wer = round(compute_wer(asr_text, final_text), 4)

        latest_judgement = (
            self.db.execute(
                select(AsrJudgement)
                .where(AsrJudgement.segment_id == seg.id)
                .order_by(AsrJudgement.created_at.desc())
                .limit(1)
            ).scalar_one_or_none()
        )
        is_rework = seg.id in compute_needs_rework_ids(self.db, [seg])
        needs_status_promotion = payload.auto_submit and seg.status not in {
            "accepted",
            "in_review",
        }
        if (
            not is_rework
            and not needs_status_promotion
            and latest_judgement is not None
            and latest_judgement.verdict == payload.verdict
            and list(latest_judgement.error_types or []) == error_types
            and (cur_tr.text if cur_tr else "") == final_text
        ):
            # Idempotent no-op: avoid appending duplicate transcripts/judgements on double click.
            return self._segment_to_detail(seg)

        work_ts = utc_now()
        latest_rev: Review | None = None
        if is_rework:
            latest_rev = (
                self.db.execute(
                    select(Review)
                    .where(Review.segment_id == seg.id)
                    .order_by(Review.created_at.desc(), Review.id.desc())
                    .limit(1)
                ).scalar_one_or_none()
            )
            rev_dt = ensure_utc(latest_rev.created_at) if latest_rev else None
            if rev_dt is not None and work_ts <= rev_dt:
                work_ts = rev_dt + timedelta(microseconds=1000)

        tr = Transcript(
            segment_id=seg.id,
            source="human",
            text=final_text,
            text_spoken=payload.text_spoken or normalize_vietnamese_text(final_text),
            words=[],
            aligned_by="manual",
            created_by=actor_id,
            created_at=work_ts,
        )
        self.db.add(tr)
        self.db.flush()

        self.db.add(
            AsrJudgement(
                segment_id=seg.id,
                verdict=payload.verdict,
                error_types=error_types,
                wer_vs_final=wer,
                user_id=actor_id,
                created_at=work_ts,
            )
        )
        seg.current_transcript_id = tr.id
        audio = self.db.get(AudioFile, seg.audio_id)

        if payload.auto_submit:
            if is_rework:
                seg.status = "in_review"
                if audio is not None:
                    self._ensure_rework_review_task(
                        audio=audio,
                        seg=seg,
                        actor_id=actor_id,
                        fallback_reviewer_id=latest_rev.reviewer_id if latest_rev else None,
                    )
            elif seg.status == "in_review":
                seg.status = "in_review"
            else:
                seg.status = "accepted"
        else:
            seg.status = "editing"

        if actor_id:
            seg.last_editor_id = actor_id
        seg.work_ms = int(seg.work_ms or 0) + payload.work_ms
        seg.version = int(seg.version or 1) + 1

        if payload.auto_submit and audio is not None:
            self._sync_after_segment_submit(audio)

        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=audio.project_id if audio else None,
                entity="segment",
                entity_id=seg.id,
                action=f"verdict:{payload.verdict}",
                after={
                    "error_types": error_types,
                    "wer_vs_final": wer,
                    "auto_submit": payload.auto_submit,
                    "status": seg.status,
                },
            )
        )
        self.db.commit()
        return self._segment_to_detail(seg)

    def submit_audio(
        self,
        audio_id: str,
        actor_id: str | None = None,
        allowed_segment_ids: set[str] | None = None,
    ) -> SubmitAudioResponse:
        audio = self.db.get(AudioFile, audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {audio_id}")

        all_segs = (
            self.db.execute(
                select(Segment).where(Segment.audio_id == audio_id, Segment.superseded.is_(False))
            )
            .scalars()
            .all()
        )
        segs = (
            [s for s in all_segs if s.id in allowed_segment_ids]
            if allowed_segment_ids is not None
            else all_segs
        )
        seg_ids = [s.id for s in segs]
        judged_ids: set[str] = set()
        if seg_ids:
            judged_ids = set(
                self.db.execute(
                    select(AsrJudgement.segment_id).where(AsrJudgement.segment_id.in_(seg_ids))
                )
                .scalars()
                .all()
            )

        unjudged = [s for s in segs if s.id not in judged_ids and s.status != "discarded"]
        if unjudged:
            raise SubmitBlockedError(
                f"Còn {len(unjudged)} đoạn chưa chấm Đúng/Sai hoặc Loại bỏ. "
                "Vui lòng hoàn thành trước khi nộp file."
            )

        needs_rework_ids = compute_needs_rework_ids(self.db, segs)
        if needs_rework_ids:
            raise SubmitBlockedError(
                f"Còn {len(needs_rework_ids)} đoạn bị Reviewer trả lại chưa sửa/chấm lại. "
                "Vui lòng kiểm tra và lưu lại trước khi nộp."
            )

        accepted, in_review, discarded, assigned_reviewers = ReviewService(
            self.db
        ).sample_and_assign_on_submit(
            audio=audio,
            submitter_id=actor_id,
            submitted_segments=segs,
        )

        if allowed_segment_ids is not None and actor_id:
            my_open_tasks = (
                self.db.execute(
                    select(Task).where(
                        Task.audio_id == audio.id,
                        Task.assignee_id == actor_id,
                        Task.type == "annotate",
                        Task.state != "done",
                    )
                )
                .scalars()
                .all()
            )
            for task in my_open_tasks:
                task.state = "done"
        else:
            open_tasks = (
                self.db.execute(
                    select(Task).where(
                        Task.audio_id == audio.id,
                        Task.type == "annotate",
                        Task.state != "done",
                    )
                )
                .scalars()
                .all()
            )
            for task in open_tasks:
                task.state = "done"

        if audio.status == "done":
            audio.submitted_at = utc_now()

        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=audio.project_id,
                entity="audio_file",
                entity_id=audio.id,
                action="submit" if allowed_segment_ids is None else "submit_slice",
                after={
                    "accepted_segments": accepted,
                    "in_review_segments": in_review,
                    "discarded_segments": discarded,
                    "assigned_reviewers": [
                        {"id": r.reviewer_id, "count": r.segment_count}
                        for r in assigned_reviewers
                    ],
                },
            )
        )
        self.db.commit()
        return SubmitAudioResponse(
            id=audio.id,
            status=audio.status,
            accepted_segments=accepted,
            in_review_segments=in_review,
            discarded_segments=discarded,
            assigned_reviewers=assigned_reviewers,
        )

    def update_speaker_role(
        self, audio_id: str, label: str, role: str | None
    ) -> dict[str, Any]:
        sp = self.db.execute(
            select(FileSpeaker).where(
                FileSpeaker.audio_id == audio_id, FileSpeaker.local_label == label
            )
        ).scalar_one_or_none()
        if sp is None:
            raise SpeakerNotFoundError(f"Speaker {label!r} not found in audio {audio_id}")
        sp.role = role
        self.db.commit()
        return {
            "id": sp.id,
            "audio_id": sp.audio_id,
            "local_label": sp.local_label,
            "role": sp.role,
            "speaker_id": sp.speaker_id,
        }

    def update_project(
        self,
        project_id: str,
        payload: ProjectUpdateRequest,
        actor_id: str | None = None,
    ) -> dict[str, Any]:
        project = self._require_project(project_id)
        if payload.name is not None:
            clean_name = payload.name.strip()
            if not clean_name:
                raise ValueError("Tên project không được để trống.")
            project.name = clean_name
        if payload.purposes is not None:
            project.purposes = payload.purposes
        if payload.label_schema is not None:
            project.label_schema = payload.label_schema
        if payload.cut_params is not None:
            project.cut_params = payload.cut_params
        if payload.review_sampling is not None:
            project.review_sampling = payload.review_sampling
        if payload.model_config_data is not None:
            project.model_config = payload.model_config_data
        if payload.guideline_url is not None:
            project.guideline_url = payload.guideline_url

        self.db.add(
            AuditLog(
                user_id=actor_id,
                project_id=project.id,
                entity="project",
                entity_id=project.id,
                action="update",
                after={"name": project.name, "cut_params": project.cut_params},
            )
        )
        self.db.commit()
        return {
            "id": project.id,
            "name": project.name,
            "purposes": project.purposes,
            "label_schema": project.label_schema,
            "cut_params": project.cut_params,
            "review_sampling": project.review_sampling,
            "model_config": project.model_config,
            "guideline_url": project.guideline_url,
        }

    def list_runtime_models(self) -> list[ModelRuntimeStatus]:
        has_ffmpeg = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None
        vad_path = Path(self.settings.silero_vad_model_path)
        vad_exists = vad_path.exists()
        vad_detail = (
            f"ONNX CPU · {vad_path.stat().st_size / (1024 * 1024):.2f} MB ({vad_path.name})"
            if vad_exists
            else f"Thiếu file model tại {self.settings.silero_vad_model_path}"
        )
        asr_ready = bool(self.settings.voice_api_key)
        asr_detail = (
            f"API đã cấu hình ({self.settings.voice_api_base_url})"
            if asr_ready
            else "Chưa cấu hình VOICE_API_KEY trong .env"
        )
        return [
            ModelRuntimeStatus(
                key="normalize",
                kind="normalize",
                name="ffmpeg / ffprobe",
                status="ready" if has_ffmpeg else "missing",
                detail="Sẵn sàng chuẩn hóa audio & tách tiếng video (-vn)"
                if has_ffmpeg
                else "Không tìm thấy ffmpeg/ffprobe trong PATH",
            ),
            ModelRuntimeStatus(
                key="vad",
                kind="vad",
                name="silero-vad",
                status="ready" if vad_exists else "not_ready",
                detail=vad_detail,
            ),
            ModelRuntimeStatus(
                key="asr",
                kind="asr",
                name="Thinklabs STT v1",
                status="ready" if asr_ready else "not_ready",
                detail=asr_detail,
            ),
            ModelRuntimeStatus(
                key="diar",
                kind="diarization",
                name="pyannote community-1 (offline)",
                status="not_ready",
                detail="Chưa tích hợp model offline",
            ),
            ModelRuntimeStatus(
                key="llm",
                kind="llm",
                name="LLM hậu xử lý",
                status="not_ready",
                detail="Chưa tích hợp endpoint LLM",
            ),
        ]

    def list_project_audit_logs(self, project_id: str, limit: int = 100) -> list[AuditLogEntry]:
        self._require_project(project_id)
        rows = (
            self.db.execute(
                select(AuditLog)
                .where(AuditLog.project_id == project_id)
                .order_by(AuditLog.at.desc())
                .limit(limit)
            )
            .scalars()
            .all()
        )
        user_ids = list({r.user_id for r in rows if r.user_id})
        user_map: dict[str, User] = {}
        if user_ids:
            user_map = {
                u.id: u
                for u in self.db.execute(select(User).where(User.id.in_(user_ids))).scalars().all()
            }
        return [
            AuditLogEntry(
                id=r.id,
                project_id=r.project_id,
                user_id=r.user_id,
                user_email=user_map[r.user_id].email if r.user_id in user_map else None,
                user_name=user_map[r.user_id].full_name if r.user_id in user_map else None,
                entity=r.entity,
                entity_id=r.entity_id,
                action=r.action,
                before=r.before,
                after=r.after,
                at=ensure_utc(r.at),
            )
            for r in rows
        ]

    def list_users(self) -> list[UserSummary]:
        rows = self.db.execute(select(User).order_by(User.created_at.desc())).scalars().all()
        return [
            UserSummary(
                id=u.id,
                email=u.email,
                full_name=u.full_name,
                is_super_admin=u.is_super_admin,
                active=u.active,
                created_at=u.created_at,
            )
            for u in rows
        ]
