"""Cross-review sampling, cumulative Water-filling assignment, Quick-Fix, Reject escalation."""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from vn_voice_shared.text_norm import compute_wer, normalize_vietnamese_text

from voice_api.db.base import UtcDatetime, ensure_utc
from voice_api.db.models import (
    AsrJudgement,
    AudioFile,
    AuditLog,
    FileSpeaker,
    Project,
    Review,
    Segment,
    Task,
    Transcript,
    User,
    UserProjectRole,
)
from voice_api.services.ingest import (
    AudioNotFoundError,
    ProjectNotFoundError,
    _chunked,
    _format_segment_ranges,
    compute_needs_rework_ids,
)

_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)

DEFAULT_SAMPLING = {
    "red": 100,
    "yellow": 30,
    "green": 10,
    "reject_threshold": 20,
}

# Re-use exceptions cleanly across routers
class ReviewNotFoundError(LookupError):
    """Raised when a target segment or audio is missing."""


class ReviewForbiddenError(PermissionError):
    """Raised on RBAC violation or self-review attempt."""


class ReviewConflictError(RuntimeError):
    """Raised on invalid state transition or optimistic locking conflict."""


class ReviewerAssignmentBrief(BaseModel):
    reviewer_id: str
    reviewer_name: str
    reviewer_email: str
    segment_count: int
    in_review_count: int = 0
    approved_count: int = 0
    segment_ranges: list[str] = Field(default_factory=list)


class ReviewerFileProgress(BaseModel):
    audio_id: str
    audio_name: str
    assigned_in_review_count: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    total_segments: int = 0
    segment_ranges: list[str] = Field(default_factory=list)


class AnnotatorFileProgress(BaseModel):
    audio_id: str
    audio_name: str
    in_review_count: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    accepted_count: int = 0
    total_reviewed_or_pending: int = 0
    reject_rate_pct: float = 0.0
    reject_threshold_pct: float = 20.0
    escalated_100pct: bool = False
    unassigned_in_review_count: int = 0
    reviewers: list[ReviewerAssignmentBrief] = Field(default_factory=list)


class AnnotatorProgressRow(BaseModel):
    user_id: str
    full_name: str
    email: str
    total_in_review: int = 0
    total_approved: int = 0
    total_rejected: int = 0
    reject_rate_pct: float = 0.0
    files: list[AnnotatorFileProgress] = Field(default_factory=list)


class ReviewFileDispatchRow(BaseModel):
    audio_id: str
    audio_name: str
    total_segments: int = 0
    labeled_eligible_count: int = 0
    in_review_count: int = 0
    unassigned_in_review_count: int = 0
    accepted_count: int = 0
    judged_editing_count: int = 0
    approved_count: int = 0
    editors: list[str] = Field(default_factory=list)
    reviewer_allocations: list[ReviewerAssignmentBrief] = Field(default_factory=list)


class ReviewDispatchSegmentRow(BaseModel):
    segment_id: str
    audio_id: str
    seg_index: int
    start_ms: int
    end_ms: int
    priority: str
    status: str
    verdict: str | None = None
    current_text: str | None = None
    asr_text: str | None = None
    editor_id: str | None = None
    editor_name: str | None = None
    editor_email: str | None = None
    reviewer_id: str | None = None
    reviewer_name: str | None = None
    reviewer_email: str | None = None
    needs_rework: bool = False
    review_eligible: bool = False
    ineligible_reason: str | None = None


class DispatchReviewRequest(BaseModel):
    reviewer_ids: list[str] = Field(default_factory=list)
    segment_ids: list[str] = Field(default_factory=list)
    audio_ids: list[str] = Field(default_factory=list)
    scope: Literal["in_review", "all_labeled"] = "in_review"
    only_unassigned: bool = False


class DispatchReviewResponse(BaseModel):
    project_id: str
    dispatched_count: int = 0
    promoted_count: int = 0
    unassigned_count: int = 0
    skipped_self_review_count: int = 0
    assignments: list[ReviewerAssignmentBrief] = Field(default_factory=list)


class BatchReviewStats(BaseModel):
    audio_id: str
    editor_id: str
    editor_name: str
    total_segments: int = 0
    sampled_count: int = 0
    in_review_count: int = 0
    approved_count: int = 0
    accepted_count: int = 0
    rejected_count: int = 0
    reject_rate_pct: float = 0.0
    reject_threshold_pct: float = 20.0
    escalated_100pct: bool = False


class LatestReviewInfo(BaseModel):
    id: str
    decision: str
    reason: str | None = None
    reviewer_id: str
    reviewer_name: str
    created_at: UtcDatetime | None = None


class ReviewQueueItem(BaseModel):
    segment_id: str
    audio_id: str
    audio_name: str
    seg_index: int
    audio_segment_count: int
    channel: int
    start_ms: int
    end_ms: int
    priority: str
    status: str
    version: int
    speaker_local: str | None = None
    role: str | None = None
    tags: list[str] = Field(default_factory=list)
    note: str = ""
    snr_db: float | None = None
    asr_text: str | None = None
    llm_text: str | None = None
    current_text: str | None = None
    asr_spoken: str | None = None
    current_spoken: str | None = None
    annotator_text: str | None = None
    annotator_spoken: str | None = None
    verdict: str | None = None
    error_types: list[str] = Field(default_factory=list)
    wer_vs_final: float | None = None
    editor_id: str | None = None
    editor_name: str | None = None
    editor_email: str | None = None
    reviewer_id: str | None = None
    reviewer_name: str | None = None
    latest_review: LatestReviewInfo | None = None
    batch_stats: BatchReviewStats


class ReviewFileSummary(BaseModel):
    audio_id: str
    audio_name: str
    pending_count: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    total_assigned: int = 0


class ReviewQueueResponse(BaseModel):
    project_id: str
    total_pending: int = 0
    total_completed: int = 0
    files: list[ReviewFileSummary] = Field(default_factory=list)
    items: list[ReviewQueueItem] = Field(default_factory=list)
    reviewed_items: list[ReviewQueueItem] = Field(default_factory=list)


class ReviewCreateRequest(BaseModel):
    segment_id: str = Field(min_length=1)
    decision: Literal["approve", "reject"]
    reason: str | None = None
    edited_text: str | None = None
    version: int | None = None


class ReviewDecisionResponse(BaseModel):
    review_id: str
    segment_id: str
    audio_id: str
    decision: str
    segment_status: str
    version: int
    quick_fixed: bool = False
    escalated_to_100pct: bool = False
    escalated_segments_count: int = 0
    batch_stats: BatchReviewStats


class ReviewerWorkloadRow(BaseModel):
    user_id: str
    full_name: str
    email: str
    role: str
    cumulative_total_segments: int = 0
    reviewed_count: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    open_in_review_count: int = 0
    reject_rate_pct: float = 0.0
    files: list[ReviewerFileProgress] = Field(default_factory=list)


class ReviewBatchOverviewRow(BaseModel):
    audio_id: str
    audio_name: str
    editor_id: str
    editor_name: str
    editor_email: str
    total_segments: int = 0
    accepted_count: int = 0
    in_review_count: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    unassigned_in_review_count: int = 0
    reject_rate_pct: float = 0.0
    reject_threshold_pct: float = 20.0
    escalated_100pct: bool = False
    reviewers: list[ReviewerAssignmentBrief] = Field(default_factory=list)


class ReopenableSegmentRow(BaseModel):
    segment_id: str
    audio_id: str
    audio_name: str
    seg_index: int
    start_ms: int
    end_ms: int
    status: str
    priority: str
    current_text: str | None = None
    editor_name: str | None = None
    latest_reviewer_name: str | None = None
    latest_reviewed_at: UtcDatetime | None = None


class ReviewOverviewResponse(BaseModel):
    project_id: str
    review_sampling: dict[str, Any] = Field(default_factory=dict)
    reviewer_workloads: list[ReviewerWorkloadRow] = Field(default_factory=list)
    annotator_progress: list[AnnotatorProgressRow] = Field(default_factory=list)
    dispatch_files: list[ReviewFileDispatchRow] = Field(default_factory=list)
    batches: list[ReviewBatchOverviewRow] = Field(default_factory=list)
    locked_segments: list[ReopenableSegmentRow] = Field(default_factory=list)


class ReassignReviewRequest(BaseModel):
    audio_id: str = Field(min_length=1)
    editor_id: str | None = None
    segment_ids: list[str] = Field(default_factory=list)
    reviewer_ids: list[str] = Field(min_length=1)


class ReassignReviewResponse(BaseModel):
    project_id: str
    reassigned_count: int
    assignments: list[ReviewerAssignmentBrief] = Field(default_factory=list)


class ReopenSegmentResponse(BaseModel):
    segment_id: str
    audio_id: str
    status: str
    version: int


def _get_sampling_config(project: Project | None) -> dict[str, float]:
    raw = (project.review_sampling if project else None) or {}
    return {
        "red": float(raw.get("red", DEFAULT_SAMPLING["red"])),
        "yellow": float(raw.get("yellow", DEFAULT_SAMPLING["yellow"])),
        "green": float(raw.get("green", DEFAULT_SAMPLING["green"])),
        "reject_threshold": float(
            raw.get("reject_threshold", DEFAULT_SAMPLING["reject_threshold"])
        ),
    }


def _classify_segment_review_eligibility(
    seg: Segment,
    judged_seg_ids: set[str],
    needs_rework_ids: set[str],
) -> tuple[bool, str | None]:
    """Return (eligible_for_review_dispatch, reason_if_not)."""
    if seg.status == "approved":
        return False, "Đã duyệt xong (dùng Mở khóa nếu cần sửa)"
    if seg.status == "discarded":
        return False, "Đoạn đã loại bỏ"
    if seg.id in needs_rework_ids:
        return False, "Đang chờ Annotator sửa lại sau Reject"
    if seg.status in {"in_review", "accepted"}:
        return True, None
    if seg.status == "editing" and (seg.id in judged_seg_ids or seg.last_editor_id is not None):
        return True, None
    return False, "Chưa gán nhãn xong"


def _evenly_spaced_sample(segs: list[Segment], rate_pct: float) -> list[Segment]:
    if not segs or rate_pct <= 0:
        return []
    if rate_pct >= 100:
        return list(segs)
    k = max(1, math.ceil(len(segs) * rate_pct / 100.0))
    if k >= len(segs):
        return list(segs)
    # Spread picks uniformly across start, middle, and end of the annotator's slice
    picks: list[Segment] = []
    used: set[int] = set()
    for i in range(k):
        idx = min(len(segs) - 1, int(i * len(segs) / k))
        while idx in used and idx < len(segs) - 1:
            idx += 1
        while idx in used and idx > 0:
            idx -= 1
        used.add(idx)
        picks.append(segs[idx])
    return sorted(picks, key=lambda s: (s.start_ms, s.id))


class ReviewService:
    def __init__(self, db: Session) -> None:
        self.db = db

    def _require_project(self, project_id: str) -> Project:
        proj = self.db.get(Project, project_id)
        if proj is None:
            raise ProjectNotFoundError(f"Project not found: {project_id}")
        return proj

    def _ordered_audio_segments(self, audio_id: str) -> tuple[list[Segment], dict[str, int]]:
        segs = (
            self.db.execute(
                select(Segment)
                .where(Segment.audio_id == audio_id, Segment.superseded.is_(False))
                .order_by(Segment.start_ms.asc(), Segment.id.asc())
            )
            .scalars()
            .all()
        )
        return list(segs), {s.id: idx for idx, s in enumerate(segs, start=1)}

    def _segment_submitter_map(
        self,
        audio_id: str,
        segs: list[Segment],
    ) -> dict[str, str]:
        """Determine the original annotator/submitter ID for each segment on an audio file.

        Prefers explicit `annotate` task ownership so a reviewer's quick-fix update
        to `last_editor_id` never shifts the segment into the reviewer's annotator batch.
        """
        audio = self.db.get(AudioFile, audio_id)
        tasks = (
            self.db.execute(
                select(Task)
                .where(Task.audio_id == audio_id, Task.type == "annotate")
                .order_by(Task.created_at.asc(), Task.id.asc())
            )
            .scalars()
            .all()
        )
        owner: dict[str, str] = {}
        for t in tasks:
            t_sids = list(t.segment_ids or [])
            if t_sids:
                for sid in t_sids:
                    owner[sid] = t.assignee_id
            else:
                for s in segs:
                    owner.setdefault(s.id, t.assignee_id)
        if audio and audio.assignee_id and not tasks:
            for s in segs:
                owner.setdefault(s.id, audio.assignee_id)
        for s in segs:
            if s.id not in owner and s.last_editor_id:
                owner[s.id] = s.last_editor_id
        return owner

    def _load_latest_reviews_by_seg(self, seg_ids: list[str]) -> dict[str, Review]:
        if not seg_ids:
            return {}
        rows: list[Review] = []
        for chunk in _chunked(seg_ids):
            rows.extend(
                self.db.execute(select(Review).where(Review.segment_id.in_(chunk)))
                .scalars()
                .all()
            )
        rows.sort(
            key=lambda r: (ensure_utc(r.created_at) or _EPOCH_UTC, r.id),
            reverse=True,
        )
        latest: dict[str, Review] = {}
        for r in rows:
            latest.setdefault(r.segment_id, r)
        return latest

    def _load_rejected_seg_ids(self, seg_ids: list[str]) -> set[str]:
        if not seg_ids:
            return set()
        out: set[str] = set()
        for chunk in _chunked(seg_ids):
            out.update(
                self.db.execute(
                    select(Review.segment_id).where(
                        Review.segment_id.in_(chunk), Review.decision == "reject"
                    )
                )
                .scalars()
                .all()
            )
        return out

    def _load_all_reviewed_seg_ids(self, seg_ids: list[str]) -> set[str]:
        if not seg_ids:
            return set()
        out: set[str] = set()
        for chunk in _chunked(seg_ids):
            out.update(
                self.db.execute(select(Review.segment_id).where(Review.segment_id.in_(chunk)))
                .scalars()
                .all()
            )
        return out

    def _get_eligible_reviewers(self, project_id: str, excluded_user_id: str | None) -> list[User]:
        """Tier 1: project reviewers != editor. Tier 2: project admins. Tier 3: super admins."""
        role_rows = (
            self.db.execute(
                select(UserProjectRole, User)
                .join(User, User.id == UserProjectRole.user_id)
                .where(UserProjectRole.project_id == project_id, User.active.is_(True))
                .order_by(User.created_at.asc(), User.id.asc())
            )
            .all()
        )
        tier1 = [
            u for upr, u in role_rows if upr.role == "reviewer" and u.id != excluded_user_id
        ]
        if tier1:
            return tier1
        tier2 = [
            u for upr, u in role_rows if upr.role == "admin" and u.id != excluded_user_id
        ]
        if tier2:
            return tier2
        tier3 = (
            self.db.execute(
                select(User)
                .where(User.is_super_admin.is_(True), User.active.is_(True))
                .order_by(User.created_at.asc(), User.id.asc())
            )
            .scalars()
            .all()
        )
        return [u for u in tier3 if u.id != excluded_user_id]

    def _compute_cumulative_review_loads(
        self,
        project_id: str,
        reviewer_ids: list[str],
    ) -> dict[str, int]:
        """Cumulative load L(r) = |union(all assigned review segs, all completed reviews)|."""
        if not reviewer_ids:
            return {}
        seen_by_user: dict[str, set[str]] = {uid: set() for uid in reviewer_ids}
        task_rows = (
            self.db.execute(
                select(Task.assignee_id, Task.segment_ids).where(
                    Task.project_id == project_id,
                    Task.type == "review",
                    Task.assignee_id.in_(reviewer_ids),
                )
            ).all()
        )
        for uid, seg_ids in task_rows:
            for sid in seg_ids or []:
                seen_by_user.setdefault(uid, set()).add(sid)

        rev_rows = (
            self.db.execute(
                select(Review.reviewer_id, Review.segment_id)
                .join(Segment, Segment.id == Review.segment_id)
                .join(AudioFile, AudioFile.id == Segment.audio_id)
                .where(
                    AudioFile.project_id == project_id,
                    Review.reviewer_id.in_(reviewer_ids),
                )
            ).all()
        )
        for uid, sid in rev_rows:
            seen_by_user.setdefault(uid, set()).add(sid)

        return {uid: len(seen_by_user.get(uid, set())) for uid in reviewer_ids}

    def _assign_review_segments_fairly(
        self,
        *,
        project_id: str,
        audio_id: str,
        segments: list[Segment],
        candidates: list[User],
        seg_index_map: dict[str, int],
    ) -> list[ReviewerAssignmentBrief]:
        """Assign contiguous slices using Water-filling on cumulative review load."""
        if not segments or not candidates:
            return []

        ordered = sorted(segments, key=lambda s: (s.start_ms, s.id))
        cand_ids = [u.id for u in candidates]
        cand_map = {u.id: u for u in candidates}
        loads = self._compute_cumulative_review_loads(project_id, cand_ids)
        quotas: dict[str, int] = {uid: 0 for uid in cand_ids}

        # Water-filling: repeatedly give +1 to whoever has the smallest (cumulative load + quota)
        for _ in ordered:
            winner = min(cand_ids, key=lambda uid: (loads.get(uid, 0) + quotas[uid], uid))
            quotas[winner] += 1

        # Slice chronologically into contiguous chunks for natural conversation listening
        assigned_map: dict[str, list[Segment]] = {}
        cursor = 0
        for uid in cand_ids:
            q = quotas[uid]
            if q <= 0:
                continue
            assigned_map[uid] = ordered[cursor : cursor + q]
            cursor += q

        existing_tasks = (
            self.db.execute(
                select(Task).where(
                    Task.project_id == project_id,
                    Task.audio_id == audio_id,
                    Task.type == "review",
                    Task.assignee_id.in_(list(assigned_map.keys())),
                )
            )
            .scalars()
            .all()
        )
        task_by_user = {t.assignee_id: t for t in existing_tasks}
        briefs: list[ReviewerAssignmentBrief] = []

        for uid, chunk in assigned_map.items():
            new_sids = [s.id for s in chunk]
            task = task_by_user.get(uid)
            if task is None:
                self.db.add(
                    Task(
                        project_id=project_id,
                        audio_id=audio_id,
                        assignee_id=uid,
                        type="review",
                        segment_ids=new_sids,
                        state="todo",
                    )
                )
            else:
                merged = list(dict.fromkeys(list(task.segment_ids or []) + new_sids))
                merged.sort(key=lambda sid: seg_index_map.get(sid, 999999))
                task.segment_ids = merged
                task.state = "todo"
            u = cand_map[uid]
            indices = sorted(seg_index_map[s.id] for s in chunk if s.id in seg_index_map)
            briefs.append(
                ReviewerAssignmentBrief(
                    reviewer_id=uid,
                    reviewer_name=u.full_name or u.email,
                    reviewer_email=u.email,
                    segment_count=len(chunk),
                    segment_ranges=_format_segment_ranges(indices),
                )
            )
        return briefs

    def _compute_batch_stats(
        self,
        *,
        audio_id: str,
        editor_id: str,
        editor_name: str,
        cluster_segs: list[Segment],
        threshold_pct: float,
        reviewed_seg_ids: set[str],
        rejected_seg_ids: set[str],
    ) -> BatchReviewStats:
        sampled_ids = {
            s.id for s in cluster_segs if s.status == "in_review" or s.id in reviewed_seg_ids
        }
        rej_count = sum(1 for s in cluster_segs if s.id in rejected_seg_ids)
        in_rev = sum(1 for s in cluster_segs if s.status == "in_review")
        appr = sum(1 for s in cluster_segs if s.status == "approved")
        acc = sum(1 for s in cluster_segs if s.status == "accepted")
        rate = round((rej_count / len(sampled_ids)) * 100.0, 1) if sampled_ids else 0.0
        escalated = bool(sampled_ids) and rate > threshold_pct
        return BatchReviewStats(
            audio_id=audio_id,
            editor_id=editor_id,
            editor_name=editor_name,
            total_segments=len(cluster_segs),
            sampled_count=len(sampled_ids),
            in_review_count=in_rev,
            approved_count=appr,
            accepted_count=acc,
            rejected_count=rej_count,
            reject_rate_pct=rate,
            reject_threshold_pct=threshold_pct,
            escalated_100pct=escalated,
        )

    def _sync_review_tasks_and_audio_status(
        self,
        audio: AudioFile,
        all_segs: list[Segment] | None = None,
    ) -> None:
        if all_segs is None:
            all_segs, _ = self._ordered_audio_segments(audio.id)
        seg_status = {s.id: s.status for s in all_segs}
        review_tasks = (
            self.db.execute(
                select(Task).where(Task.audio_id == audio.id, Task.type == "review")
            )
            .scalars()
            .all()
        )
        for task in review_tasks:
            has_open = any(seg_status.get(sid) == "in_review" for sid in (task.segment_ids or []))
            task.state = "todo" if has_open else "done"

        if not all_segs:
            return
        statuses = {s.status for s in all_segs}
        if statuses <= {"accepted", "approved", "discarded"}:
            audio.status = "done"
        elif "in_review" in statuses and not (statuses & {"todo", "editing", "pending"}):
            audio.status = "in_review"
        elif "editing" in statuses:
            audio.status = "editing"
        else:
            audio.status = "todo"

    def sample_and_assign_on_submit(
        self,
        *,
        audio: AudioFile,
        submitter_id: str | None,
        submitted_segments: list[Segment],
    ) -> tuple[int, int, int, list[ReviewerAssignmentBrief]]:
        """Apply stratified sampling per (audio, annotator) and Water-filling reviewer split."""
        project = self._require_project(audio.project_id)
        cfg = _get_sampling_config(project)
        all_segs, seg_index_map = self._ordered_audio_segments(audio.id)
        submitter_map = self._segment_submitter_map(audio.id, all_segs)

        discarded = 0
        candidates_to_sample: list[Segment] = []
        for s in submitted_segments:
            if s.status == "discarded":
                discarded += 1
            elif s.status in {"accepted", "approved", "in_review"}:
                # Already finalized or waiting in review; leave intact
                continue
            else:
                candidates_to_sample.append(s)

        if not candidates_to_sample:
            self._sync_review_tasks_and_audio_status(audio)
            return 0, 0, discarded, []

        # Determine if this (audio, submitter) cluster is already escalated (> reject_threshold)
        cand_ids_set = {x.id for x in candidates_to_sample}
        cluster_segs = [
            s
            for s in all_segs
            if submitter_id
            and (submitter_map.get(s.id) == submitter_id or s.id in cand_ids_set)
        ]
        cluster_ids = [s.id for s in cluster_segs]
        reviewed_ids = self._load_all_reviewed_seg_ids(cluster_ids)
        rejected_ids = self._load_rejected_seg_ids(cluster_ids)
        already_sampled_count = sum(
            1 for s in cluster_segs if s.status == "in_review" or s.id in reviewed_ids
        )
        already_escalated = (
            already_sampled_count > 0
            and (len(rejected_ids) / already_sampled_count) * 100.0 > cfg["reject_threshold"]
        )

        # Always force previously rejected segments back into review (100% re-review)
        forced_ids = {s.id for s in candidates_to_sample if s.id in rejected_ids}
        selected_ids: set[str] = set(forced_ids)

        if already_escalated:
            selected_ids.update(s.id for s in candidates_to_sample)
        else:
            remaining = [s for s in candidates_to_sample if s.id not in forced_ids]
            for prio in ("red", "yellow", "green"):
                grp = sorted(
                    [s for s in remaining if s.priority == prio],
                    key=lambda s: (s.start_ms, s.id),
                )
                picked = _evenly_spaced_sample(grp, cfg[prio])
                selected_ids.update(s.id for s in picked)

        in_review_segs: list[Segment] = []
        accepted_count = 0
        for s in candidates_to_sample:
            if s.id in selected_ids:
                s.status = "in_review"
                in_review_segs.append(s)
            else:
                s.status = "accepted"
                accepted_count += 1

        eligible_reviewers = self._get_eligible_reviewers(audio.project_id, submitter_id)
        assigned_briefs = self._assign_review_segments_fairly(
            project_id=audio.project_id,
            audio_id=audio.id,
            segments=in_review_segs,
            candidates=eligible_reviewers,
            seg_index_map=seg_index_map,
        )
        self._sync_review_tasks_and_audio_status(audio)
        return accepted_count, len(in_review_segs), discarded, assigned_briefs

    def get_review_queue(
        self,
        *,
        project_id: str,
        actor: User,
        actor_role: str,
        audio_id: str | None = None,
    ) -> ReviewQueueResponse:
        project = self._require_project(project_id)
        cfg = _get_sampling_config(project)
        is_admin = actor_role in {"super_admin", "admin"}

        # 1. Discover ONLY audio files relevant to review (avoids scanning unrelated project files)
        rt_stmt = select(Task).where(
            Task.project_id == project_id,
            Task.type == "review",
        )
        if audio_id:
            rt_stmt = rt_stmt.where(Task.audio_id == audio_id)
        review_tasks = self.db.execute(rt_stmt).scalars().all()

        task_owner_by_seg: dict[str, str] = {}
        my_assigned_seg_ids: set[str] = set()
        candidate_audio_ids: set[str] = set()
        for t in review_tasks:
            if is_admin or t.assignee_id == actor.id:
                candidate_audio_ids.add(t.audio_id)
            for sid in t.segment_ids or []:
                task_owner_by_seg[sid] = t.assignee_id
                if t.assignee_id == actor.id:
                    my_assigned_seg_ids.add(sid)

        if is_admin:
            in_rev_stmt = (
                select(Segment.audio_id)
                .join(AudioFile, AudioFile.id == Segment.audio_id)
                .where(
                    AudioFile.project_id == project_id,
                    Segment.superseded.is_(False),
                    Segment.status == "in_review",
                )
                .distinct()
            )
            if audio_id:
                in_rev_stmt = in_rev_stmt.where(Segment.audio_id == audio_id)
            candidate_audio_ids.update(self.db.execute(in_rev_stmt).scalars().all())

        rev_aid_stmt = (
            select(Segment.audio_id)
            .join(Review, Review.segment_id == Segment.id)
            .join(AudioFile, AudioFile.id == Segment.audio_id)
            .where(
                AudioFile.project_id == project_id,
                Segment.superseded.is_(False),
            )
            .distinct()
        )
        if not is_admin:
            rev_aid_stmt = rev_aid_stmt.where(Review.reviewer_id == actor.id)
        if audio_id:
            rev_aid_stmt = rev_aid_stmt.where(Segment.audio_id == audio_id)
        candidate_audio_ids.update(self.db.execute(rev_aid_stmt).scalars().all())

        if not candidate_audio_ids:
            return ReviewQueueResponse(project_id=project_id)

        # 2. Bulk-load candidate audios, segments, and annotate tasks (zero per-audio N+1)
        cand_list = list(candidate_audio_ids)
        audios: list[AudioFile] = []
        for chunk in _chunked(cand_list):
            audios.extend(
                self.db.execute(
                    select(AudioFile).where(
                        AudioFile.project_id == project_id,
                        AudioFile.id.in_(chunk),
                    )
                )
                .scalars()
                .all()
            )
        audios.sort(
            key=lambda a: (ensure_utc(a.created_at) or _EPOCH_UTC, a.id),
            reverse=True,
        )
        if not audios:
            return ReviewQueueResponse(project_id=project_id)

        audio_ids = [a.id for a in audios]
        audio_map = {a.id: a for a in audios}

        raw_segs: list[Segment] = []
        for chunk in _chunked(audio_ids):
            raw_segs.extend(
                self.db.execute(
                    select(Segment).where(
                        Segment.audio_id.in_(chunk),
                        Segment.superseded.is_(False),
                    )
                )
                .scalars()
                .all()
            )
        raw_segs.sort(key=lambda s: (s.audio_id, s.start_ms, s.id))

        all_segs_by_audio: dict[str, list[Segment]] = {aid: [] for aid in audio_ids}
        all_seg_ids: list[str] = []
        for s in raw_segs:
            all_segs_by_audio.setdefault(s.audio_id, []).append(s)
            all_seg_ids.append(s.id)

        if not all_seg_ids:
            return ReviewQueueResponse(project_id=project_id)

        seg_index_by_audio: dict[str, dict[str, int]] = {
            aid: {s.id: idx for idx, s in enumerate(segs, start=1)}
            for aid, segs in all_segs_by_audio.items()
        }

        ann_tasks: list[Task] = []
        for chunk in _chunked(audio_ids):
            ann_tasks.extend(
                self.db.execute(
                    select(Task).where(
                        Task.audio_id.in_(chunk),
                        Task.type == "annotate",
                    )
                )
                .scalars()
                .all()
            )
        ann_tasks.sort(key=lambda t: (ensure_utc(t.created_at) or _EPOCH_UTC, t.id))
        ann_tasks_by_audio: dict[str, list[Task]] = {aid: [] for aid in audio_ids}
        for t in ann_tasks:
            ann_tasks_by_audio.setdefault(t.audio_id, []).append(t)

        submitter_by_audio: dict[str, dict[str, str]] = {}
        for a in audios:
            segs = all_segs_by_audio[a.id]
            tasks = ann_tasks_by_audio.get(a.id, [])
            owner: dict[str, str] = {}
            for t in tasks:
                t_sids = list(t.segment_ids or [])
                if t_sids:
                    for sid in t_sids:
                        owner[sid] = t.assignee_id
                else:
                    for s in segs:
                        owner.setdefault(s.id, t.assignee_id)
            if a.assignee_id and not tasks:
                for s in segs:
                    owner.setdefault(s.id, a.assignee_id)
            for s in segs:
                if s.id not in owner and s.last_editor_id:
                    owner[s.id] = s.last_editor_id
            submitter_by_audio[a.id] = owner

        # 3. Single chunked pass over Review rows for latest/reviewed/rejected maps
        rev_rows: list[Review] = []
        for chunk in _chunked(all_seg_ids):
            rev_rows.extend(
                self.db.execute(select(Review).where(Review.segment_id.in_(chunk)))
                .scalars()
                .all()
            )
        rev_rows.sort(
            key=lambda r: (ensure_utc(r.created_at) or _EPOCH_UTC, r.id),
            reverse=True,
        )
        latest_reviews: dict[str, Review] = {}
        reviewed_seg_ids: set[str] = set()
        rejected_seg_ids: set[str] = set()
        for r in rev_rows:
            latest_reviews.setdefault(r.segment_id, r)
            reviewed_seg_ids.add(r.segment_id)
            if r.decision == "reject":
                rejected_seg_ids.add(r.segment_id)

        # 4. Load Transcript / AsrJudgement ONLY for segments actually returned in queue
        display_seg_ids = [
            s.id for s in raw_segs if s.status == "in_review" or s.id in reviewed_seg_ids
        ]
        asr_by_seg: dict[str, Transcript] = {}
        llm_by_seg: dict[str, Transcript] = {}
        human_by_seg_user: dict[tuple[str, str], Transcript] = {}
        tr_by_id: dict[str, Transcript] = {}
        judgement_by_seg: dict[str, AsrJudgement] = {}

        if display_seg_ids:
            trs: list[Transcript] = []
            for chunk in _chunked(display_seg_ids):
                trs.extend(
                    self.db.execute(select(Transcript).where(Transcript.segment_id.in_(chunk)))
                    .scalars()
                    .all()
                )
            trs.sort(
                key=lambda tr: ensure_utc(tr.created_at) or _EPOCH_UTC,
                reverse=True,
            )
            for tr in trs:
                tr_by_id[tr.id] = tr
                if tr.source == "asr" and tr.segment_id not in asr_by_seg:
                    asr_by_seg[tr.segment_id] = tr
                if tr.source == "llm" and tr.segment_id not in llm_by_seg:
                    llm_by_seg[tr.segment_id] = tr
                if tr.source == "human" and tr.created_by:
                    human_by_seg_user.setdefault((tr.segment_id, tr.created_by), tr)

            judgements: list[AsrJudgement] = []
            for chunk in _chunked(display_seg_ids):
                judgements.extend(
                    self.db.execute(select(AsrJudgement).where(AsrJudgement.segment_id.in_(chunk)))
                    .scalars()
                    .all()
                )
            judgements.sort(
                key=lambda j: ensure_utc(j.created_at) or _EPOCH_UTC,
                reverse=True,
            )
            for j in judgements:
                judgement_by_seg.setdefault(j.segment_id, j)

        speaker_by_id: dict[str, FileSpeaker] = {}
        for chunk in _chunked(audio_ids):
            for sp in (
                self.db.execute(select(FileSpeaker).where(FileSpeaker.audio_id.in_(chunk)))
                .scalars()
                .all()
            ):
                speaker_by_id[sp.id] = sp

        user_ids: set[str] = set()
        for aid in audio_ids:
            user_ids.update(submitter_by_audio[aid].values())
        user_ids.update(task_owner_by_seg.values())
        user_ids.update(r.reviewer_id for r in latest_reviews.values())
        user_map: dict[str, User] = {}
        if user_ids:
            for chunk in _chunked(list(user_ids)):
                for u in (
                    self.db.execute(select(User).where(User.id.in_(chunk))).scalars().all()
                ):
                    user_map[u.id] = u

        items: list[ReviewQueueItem] = []
        reviewed_items: list[ReviewQueueItem] = []
        file_counts: dict[str, ReviewFileSummary] = {}
        total_pending = 0
        total_completed = 0

        def _build_queue_item(
            a: AudioFile,
            s: Segment,
            segs: list[Segment],
            idx_map: dict[str, int],
            ed_id: str,
            batch_stats: BatchReviewStats,
        ) -> ReviewQueueItem:
            asr_tr = asr_by_seg.get(s.id)
            llm_tr = llm_by_seg.get(s.id)
            cur_tr = (
                tr_by_id.get(s.current_transcript_id)
                if s.current_transcript_id
                else asr_tr
            )
            asr_text = asr_tr.text if asr_tr else None
            cur_text = cur_tr.text if cur_tr else asr_text
            if ed_id and cur_tr is not None and cur_tr.created_by and cur_tr.created_by != ed_id:
                ann_tr = human_by_seg_user.get((s.id, ed_id))
                ann_text = ann_tr.text if ann_tr is not None else asr_text
            else:
                ann_text = cur_text
            sp = speaker_by_id.get(s.file_speaker_id) if s.file_speaker_id else None
            j = judgement_by_seg.get(s.id)
            ed_user = user_map.get(ed_id)
            rev_id = task_owner_by_seg.get(s.id)
            lr = latest_reviews.get(s.id)
            if s.status != "in_review" and lr is not None:
                rev_id = lr.reviewer_id
            rev_user = user_map.get(rev_id) if rev_id else None
            lr_user = user_map.get(lr.reviewer_id) if lr else None
            return ReviewQueueItem(
                segment_id=s.id,
                audio_id=a.id,
                audio_name=audio_map[a.id].name,
                seg_index=idx_map[s.id],
                audio_segment_count=len(segs),
                channel=s.channel,
                start_ms=s.start_ms,
                end_ms=s.end_ms,
                priority=s.priority,
                status=s.status,
                version=s.version,
                speaker_local=sp.local_label if sp else None,
                role=sp.role if sp else None,
                tags=list(s.tags or []),
                note=s.note or "",
                snr_db=(s.audio_metrics or {}).get("snr_db"),
                asr_text=asr_text,
                llm_text=llm_tr.text if llm_tr else None,
                current_text=cur_text,
                asr_spoken=normalize_vietnamese_text(asr_text) if asr_text else None,
                current_spoken=normalize_vietnamese_text(cur_text) if cur_text else None,
                annotator_text=ann_text,
                annotator_spoken=normalize_vietnamese_text(ann_text) if ann_text else None,
                verdict=j.verdict if j else None,
                error_types=list(j.error_types or []) if j else [],
                wer_vs_final=j.wer_vs_final if j else None,
                editor_id=ed_id or None,
                editor_name=(ed_user.full_name or ed_user.email) if ed_user else None,
                editor_email=ed_user.email if ed_user else None,
                reviewer_id=rev_id,
                reviewer_name=(rev_user.full_name or rev_user.email) if rev_user else None,
                latest_review=LatestReviewInfo(
                    id=lr.id,
                    decision=lr.decision,
                    reason=lr.reason,
                    reviewer_id=lr.reviewer_id,
                    reviewer_name=(lr_user.full_name or lr_user.email)
                    if lr_user
                    else lr.reviewer_id,
                    created_at=ensure_utc(lr.created_at),
                )
                if lr
                else None,
                batch_stats=batch_stats,
            )

        for a in audios:
            segs = all_segs_by_audio[a.id]
            s_map = submitter_by_audio[a.id]
            idx_map = seg_index_by_audio[a.id]
            # Precompute cluster stats for each editor on this audio
            by_editor: dict[str, list[Segment]] = {}
            for s in segs:
                ed = s_map.get(s.id) or ""
                by_editor.setdefault(ed, []).append(s)
            stats_by_editor: dict[str, BatchReviewStats] = {}
            for ed, ed_segs in by_editor.items():
                eu = user_map.get(ed)
                stats_by_editor[ed] = self._compute_batch_stats(
                    audio_id=a.id,
                    editor_id=ed,
                    editor_name=(eu.full_name or eu.email) if eu else (ed or "Không rõ"),
                    cluster_segs=ed_segs,
                    threshold_pct=cfg["reject_threshold"],
                    reviewed_seg_ids=reviewed_seg_ids,
                    rejected_seg_ids=rejected_seg_ids,
                )

            f_summary = ReviewFileSummary(audio_id=a.id, audio_name=a.name)
            for s in segs:
                ed_id = s_map.get(s.id) or ""
                if s.status != "in_review":
                    # Count completed reviews assigned to actor (for progress display)
                    if s.id in reviewed_seg_ids and (
                        is_admin
                        or s.id in my_assigned_seg_ids
                        or latest_reviews[s.id].reviewer_id == actor.id
                    ):
                        if s.status == "approved":
                            f_summary.approved_count += 1
                            total_completed += 1
                        elif s.id in rejected_seg_ids:
                            f_summary.rejected_count += 1
                        if ed_id != actor.id:
                            reviewed_items.append(
                                _build_queue_item(
                                    a, s, segs, idx_map, ed_id, stats_by_editor[ed_id]
                                )
                            )
                    continue

                # Strictly hide self-edited segments from EVERY role (v3 hard rule)
                if ed_id == actor.id or s.last_editor_id == actor.id:
                    continue
                if not is_admin and s.id not in my_assigned_seg_ids:
                    continue

                f_summary.pending_count += 1
                f_summary.total_assigned += 1
                total_pending += 1
                items.append(
                    _build_queue_item(a, s, segs, idx_map, ed_id, stats_by_editor[ed_id])
                )
            f_summary.total_assigned = (
                f_summary.pending_count + f_summary.approved_count + f_summary.rejected_count
            )
            if f_summary.total_assigned > 0:
                file_counts[a.id] = f_summary

        reviewed_items.sort(
            key=lambda it: (
                it.latest_review.created_at.timestamp()
                if it.latest_review and it.latest_review.created_at
                else 0.0
            ),
            reverse=True,
        )

        return ReviewQueueResponse(
            project_id=project_id,
            total_pending=total_pending,
            total_completed=total_completed,
            files=list(file_counts.values()),
            items=items,
            reviewed_items=reviewed_items,
        )

    def submit_review(
        self,
        *,
        body: ReviewCreateRequest,
        actor: User,
        actor_role: str,
    ) -> ReviewDecisionResponse:
        if actor_role not in {"super_admin", "admin", "reviewer"}:
            raise ReviewForbiddenError("Bạn không có quyền duyệt đoạn thoại.")

        seg = self.db.get(Segment, body.segment_id)
        if seg is None or seg.superseded:
            raise ReviewNotFoundError(f"Không tìm thấy đoạn: {body.segment_id}")
        audio = self.db.get(AudioFile, seg.audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {seg.audio_id}")
        project = self._require_project(audio.project_id)
        cfg = _get_sampling_config(project)

        if actor_role == "reviewer":
            has_task = any(
                seg.id in (t.segment_ids or [])
                for t in self.db.execute(
                    select(Task).where(
                        Task.audio_id == audio.id,
                        Task.assignee_id == actor.id,
                        Task.type == "review",
                    )
                )
                .scalars()
                .all()
            )
            if not has_task:
                raise ReviewForbiddenError("Bạn chỉ có quyền duyệt các đoạn được giao cho mình.")

        all_segs, seg_index_map = self._ordered_audio_segments(audio.id)
        submitter_map = self._segment_submitter_map(audio.id, all_segs)
        original_editor_id = submitter_map.get(seg.id) or seg.last_editor_id or ""

        # v3 hard rule: NEVER allow self-review for ANY role including Admin/Super admin
        if seg.last_editor_id == actor.id or (
            original_editor_id and original_editor_id == actor.id
        ):
            raise ReviewForbiddenError("Không được phép tự duyệt đoạn do chính mình sửa.")

        if seg.status != "in_review":
            raise ReviewConflictError(
                f"Đoạn đang ở trạng thái '{seg.status}', không phải 'in_review'."
            )
        if body.version is not None and body.version != seg.version:
            raise ReviewConflictError(
                f"Xung đột phiên bản: gửi v{body.version}, hiện tại là v{seg.version}."
            )

        quick_fixed = False
        escalated = False
        escalated_count = 0

        if body.decision == "approve":
            if body.edited_text is not None:
                clean_text = body.edited_text.strip()
                if not clean_text:
                    raise ValueError("Nội dung sửa nhanh không được để trống.")
                cur_tr = (
                    self.db.get(Transcript, seg.current_transcript_id)
                    if seg.current_transcript_id
                    else None
                )
                prev_text = cur_tr.text if cur_tr else ""
                if clean_text != prev_text:
                    quick_fixed = True
                    new_tr = Transcript(
                        segment_id=seg.id,
                        source="human",
                        text=clean_text,
                        text_spoken=normalize_vietnamese_text(clean_text),
                        aligned_by="manual",
                        created_by=actor.id,
                    )
                    self.db.add(new_tr)
                    self.db.flush()
                    seg.current_transcript_id = new_tr.id
                    seg.last_editor_id = actor.id

                    # Recompute wer_vs_final against immutable ASR text
                    asr_tr = (
                        self.db.execute(
                            select(Transcript)
                            .where(Transcript.segment_id == seg.id, Transcript.source == "asr")
                            .order_by(Transcript.created_at.desc())
                            .limit(1)
                        ).scalar_one_or_none()
                    )
                    latest_j = (
                        self.db.execute(
                            select(AsrJudgement)
                            .where(AsrJudgement.segment_id == seg.id)
                            .order_by(AsrJudgement.created_at.desc())
                            .limit(1)
                        ).scalar_one_or_none()
                    )
                    if asr_tr and latest_j:
                        latest_j.wer_vs_final = round(compute_wer(asr_tr.text, clean_text), 4)
                    self.db.add(
                        AuditLog(
                            user_id=actor.id,
                            project_id=audio.project_id,
                            entity="segment",
                            entity_id=seg.id,
                            action="review:quick_fix_approve",
                            before={"text": prev_text},
                            after={"text": clean_text},
                        )
                    )

            seg.status = "approved"
            seg.version += 1
            rev = Review(
                segment_id=seg.id,
                reviewer_id=actor.id,
                decision="approve",
                reason=(body.reason or "").strip() or None,
            )
            self.db.add(rev)
            self.db.flush()
            self.db.add(
                AuditLog(
                    user_id=actor.id,
                    project_id=audio.project_id,
                    entity="review",
                    entity_id=seg.id,
                    action="review:approve",
                    after={"review_id": rev.id, "quick_fixed": quick_fixed},
                )
            )
        else:
            clean_reason = (body.reason or "").strip()
            if not clean_reason:
                raise ValueError("Bắt buộc nhập lý do khi Reject đoạn.")
            seg.status = "editing"
            seg.version += 1
            rev = Review(
                segment_id=seg.id,
                reviewer_id=actor.id,
                decision="reject",
                reason=clean_reason,
            )
            self.db.add(rev)
            self.db.flush()
            self.db.add(
                AuditLog(
                    user_id=actor.id,
                    project_id=audio.project_id,
                    entity="review",
                    entity_id=seg.id,
                    action="review:reject",
                    after={"review_id": rev.id, "reason": clean_reason},
                )
            )

            # Re-open annotator's task so the rejected segment appears in /queue and /editor
            if original_editor_id:
                ann_task = (
                    self.db.execute(
                        select(Task).where(
                            Task.audio_id == audio.id,
                            Task.assignee_id == original_editor_id,
                            Task.type == "annotate",
                        )
                    ).scalar_one_or_none()
                )
                if ann_task is not None:
                    ann_task.state = "todo"
                    if ann_task.segment_ids and seg.id not in ann_task.segment_ids:
                        ann_task.segment_ids = sorted(
                            [*ann_task.segment_ids, seg.id],
                            key=lambda sid: seg_index_map.get(sid, 999999),
                        )
                else:
                    self.db.add(
                        Task(
                            project_id=audio.project_id,
                            audio_id=audio.id,
                            assignee_id=original_editor_id,
                            type="annotate",
                            segment_ids=[seg.id],
                            state="todo",
                        )
                    )

            # Check > reject_threshold escalation strictly for THIS (audio, annotator) cluster
            cluster_segs = [
                s for s in all_segs if submitter_map.get(s.id) == original_editor_id
            ]
            cluster_ids = [s.id for s in cluster_segs]
            reviewed_ids = self._load_all_reviewed_seg_ids(cluster_ids)
            rejected_ids = self._load_rejected_seg_ids(cluster_ids)
            sampled_count = sum(
                1 for s in cluster_segs if s.status == "in_review" or s.id in reviewed_ids
            )
            if (
                sampled_count > 0
                and (len(rejected_ids) / sampled_count) * 100.0 > cfg["reject_threshold"]
            ):
                accepted_to_promote = [s for s in cluster_segs if s.status == "accepted"]
                if accepted_to_promote:
                    escalated = True
                    escalated_count = len(accepted_to_promote)
                    for ps in accepted_to_promote:
                        ps.status = "in_review"
                    eligible = self._get_eligible_reviewers(audio.project_id, original_editor_id)
                    self._assign_review_segments_fairly(
                        project_id=audio.project_id,
                        audio_id=audio.id,
                        segments=accepted_to_promote,
                        candidates=eligible,
                        seg_index_map=seg_index_map,
                    )
                    self.db.add(
                        AuditLog(
                            user_id=actor.id,
                            project_id=audio.project_id,
                            entity="audio_file",
                            entity_id=audio.id,
                            action="review:escalate_100pct",
                            after={
                                "editor_id": original_editor_id,
                                "escalated_segments_count": escalated_count,
                                "reject_rate_pct": round(
                                    (len(rejected_ids) / sampled_count) * 100.0, 1
                                ),
                            },
                        )
                    )

        self._sync_review_tasks_and_audio_status(audio, all_segs=all_segs)
        self.db.commit()

        cluster_segs = [s for s in all_segs if submitter_map.get(s.id) == original_editor_id]
        cluster_ids = [s.id for s in cluster_segs]
        ed_user = self.db.get(User, original_editor_id) if original_editor_id else None
        cluster_reviewed_ids: set[str] = set()
        cluster_rejected_ids: set[str] = set()
        if cluster_ids:
            for chunk in _chunked(cluster_ids):
                for sid, decision in self.db.execute(
                    select(Review.segment_id, Review.decision).where(Review.segment_id.in_(chunk))
                ).all():
                    cluster_reviewed_ids.add(sid)
                    if decision == "reject":
                        cluster_rejected_ids.add(sid)
        stats = self._compute_batch_stats(
            audio_id=audio.id,
            editor_id=original_editor_id,
            editor_name=(ed_user.full_name or ed_user.email) if ed_user else original_editor_id,
            cluster_segs=cluster_segs,
            threshold_pct=cfg["reject_threshold"],
            reviewed_seg_ids=cluster_reviewed_ids,
            rejected_seg_ids=cluster_rejected_ids,
        )
        return ReviewDecisionResponse(
            review_id=rev.id,
            segment_id=seg.id,
            audio_id=audio.id,
            decision=rev.decision,
            segment_status=seg.status,
            version=seg.version,
            quick_fixed=quick_fixed,
            escalated_to_100pct=escalated,
            escalated_segments_count=escalated_count,
            batch_stats=stats,
        )

    def get_review_overview(self, project_id: str) -> ReviewOverviewResponse:
        project = self._require_project(project_id)
        cfg = _get_sampling_config(project)
        role_rows = (
            self.db.execute(
                select(UserProjectRole, User)
                .join(User, User.id == UserProjectRole.user_id)
                .where(
                    UserProjectRole.project_id == project_id,
                    UserProjectRole.role.in_(["reviewer", "admin"]),
                )
                .order_by(User.email.asc())
            ).all()
        )
        audios = (
            self.db.execute(
                select(AudioFile)
                .where(AudioFile.project_id == project_id)
                .order_by(AudioFile.created_at.desc(), AudioFile.id.asc())
            )
            .scalars()
            .all()
        )
        audio_ids = [a.id for a in audios]
        audio_map = {a.id: a for a in audios}

        all_segs_by_audio: dict[str, list[Segment]] = {}
        seg_index_by_audio: dict[str, dict[str, int]] = {}
        submitter_by_audio: dict[str, dict[str, str]] = {}
        all_seg_ids: list[str] = []
        for a in audios:
            segs, idx_map = self._ordered_audio_segments(a.id)
            all_segs_by_audio[a.id] = segs
            seg_index_by_audio[a.id] = idx_map
            submitter_by_audio[a.id] = self._segment_submitter_map(a.id, segs)
            all_seg_ids.extend(s.id for s in segs)

        review_tasks = (
            self.db.execute(
                select(Task).where(Task.project_id == project_id, Task.type == "review")
            )
            .scalars()
            .all()
        )
        all_reviews = (
            self.db.execute(
                select(Review)
                .where(Review.segment_id.in_(all_seg_ids))
                .order_by(Review.created_at.desc(), Review.id.desc())
            )
            .scalars()
            .all()
            if all_seg_ids
            else []
        )
        latest_review_by_seg: dict[str, Review] = {}
        reviewed_seg_ids: set[str] = set()
        rejected_seg_ids: set[str] = set()
        for r in all_reviews:
            latest_review_by_seg.setdefault(r.segment_id, r)
            reviewed_seg_ids.add(r.segment_id)
            if r.decision == "reject":
                rejected_seg_ids.add(r.segment_id)

        all_segs_flat = [s for segs in all_segs_by_audio.values() for s in segs]
        needs_rework_ids = (
            compute_needs_rework_ids(self.db, all_segs_flat) if all_segs_flat else set()
        )
        judged_seg_ids: set[str] = set()
        if all_seg_ids:
            judged_seg_ids = set(
                self.db.execute(
                    select(AsrJudgement.segment_id).where(
                        AsrJudgement.segment_id.in_(all_seg_ids)
                    )
                )
                .scalars()
                .all()
            )

        user_ids: set[str] = {u.id for _, u in role_rows}
        for aid in audio_ids:
            user_ids.update(submitter_by_audio[aid].values())
        user_ids.update(t.assignee_id for t in review_tasks)
        user_ids.update(r.reviewer_id for r in all_reviews)
        user_map: dict[str, User] = {}
        if user_ids:
            user_map = {
                u.id: u
                for u in self.db.execute(select(User).where(User.id.in_(user_ids))).scalars().all()
            }

        # Reviewer cumulative workloads + strictly scoped per-file progress
        cand_ids = [u.id for _, u in role_rows]
        cum_loads = self._compute_cumulative_review_loads(project_id, cand_ids)
        seg_by_id = {
            s.id: s for segs in all_segs_by_audio.values() for s in segs
        }
        seg_status_map = {sid: s.status for sid, s in seg_by_id.items()}
        open_by_rev: dict[str, set[str]] = {uid: set() for uid in cand_ids}
        owner_by_seg: dict[str, str] = {}
        rev_open_by_audio: dict[str, dict[str, set[str]]] = {uid: {} for uid in cand_ids}
        for t in review_tasks:
            for sid in t.segment_ids or []:
                owner_by_seg[sid] = t.assignee_id
                if seg_status_map.get(sid) == "in_review":
                    open_by_rev.setdefault(t.assignee_id, set()).add(sid)
                    s_obj = seg_by_id.get(sid)
                    if s_obj is not None:
                        rev_open_by_audio.setdefault(t.assignee_id, {}).setdefault(
                            s_obj.audio_id, set()
                        ).add(sid)

        appr_by_rev: dict[str, int] = {}
        rej_by_rev: dict[str, int] = {}
        rev_appr_by_audio: dict[str, dict[str, set[str]]] = {uid: {} for uid in cand_ids}
        rev_rej_by_audio: dict[str, dict[str, set[str]]] = {uid: {} for uid in cand_ids}
        for r in all_reviews:
            s_obj = seg_by_id.get(r.segment_id)
            if r.decision == "approve":
                appr_by_rev[r.reviewer_id] = appr_by_rev.get(r.reviewer_id, 0) + 1
                if s_obj is not None:
                    rev_appr_by_audio.setdefault(r.reviewer_id, {}).setdefault(
                        s_obj.audio_id, set()
                    ).add(r.segment_id)
            elif r.decision == "reject":
                rej_by_rev[r.reviewer_id] = rej_by_rev.get(r.reviewer_id, 0) + 1
                if s_obj is not None:
                    rev_rej_by_audio.setdefault(r.reviewer_id, {}).setdefault(
                        s_obj.audio_id, set()
                    ).add(r.segment_id)

        workloads: list[ReviewerWorkloadRow] = []
        for upr, u in role_rows:
            uid = u.id
            total_rev = appr_by_rev.get(uid, 0) + rej_by_rev.get(uid, 0)
            touched_aids = [
                a.id
                for a in audios
                if rev_open_by_audio.get(uid, {}).get(a.id)
                or rev_appr_by_audio.get(uid, {}).get(a.id)
                or rev_rej_by_audio.get(uid, {}).get(a.id)
            ]
            r_files: list[ReviewerFileProgress] = []
            for aid in touched_aids:
                open_sids = rev_open_by_audio.get(uid, {}).get(aid, set())
                appr_sids = rev_appr_by_audio.get(uid, {}).get(aid, set())
                rej_sids = rev_rej_by_audio.get(uid, {}).get(aid, set())
                all_touched = open_sids | appr_sids | rej_sids
                idx_map = seg_index_by_audio[aid]
                indices = sorted(idx_map[sid] for sid in all_touched if sid in idx_map)
                r_files.append(
                    ReviewerFileProgress(
                        audio_id=aid,
                        audio_name=audio_map[aid].name,
                        assigned_in_review_count=len(open_sids),
                        approved_count=len(appr_sids),
                        rejected_count=len(rej_sids),
                        total_segments=len(all_touched),
                        segment_ranges=_format_segment_ranges(indices),
                    )
                )
            workloads.append(
                ReviewerWorkloadRow(
                    user_id=uid,
                    full_name=u.full_name or u.email,
                    email=u.email,
                    role=upr.role,
                    cumulative_total_segments=cum_loads.get(uid, 0),
                    reviewed_count=total_rev,
                    approved_count=appr_by_rev.get(uid, 0),
                    rejected_count=rej_by_rev.get(uid, 0),
                    open_in_review_count=len(open_by_rev.get(uid, set())),
                    reject_rate_pct=round((rej_by_rev.get(uid, 0) / total_rev) * 100.0, 1)
                    if total_rev > 0
                    else 0.0,
                    files=r_files,
                )
            )

        # Dispatch table rows (all audio files with segments)
        dispatch_files: list[ReviewFileDispatchRow] = []
        for a in audios:
            segs = all_segs_by_audio[a.id]
            if not segs:
                continue
            s_map = submitter_by_audio[a.id]
            idx_map = seg_index_by_audio[a.id]
            elig_count = 0
            in_rev_count = 0
            unassigned_in_rev = 0
            acc_count = 0
            judged_edit_count = 0
            appr_count = 0
            editor_names: list[str] = []
            seen_ed_ids: set[str] = set()
            rev_in_rev_idx: dict[str, list[int]] = {}
            rev_appr_idx: dict[str, list[int]] = {}
            for s in segs:
                ed = s_map.get(s.id)
                if ed and ed not in seen_ed_ids:
                    seen_ed_ids.add(ed)
                    eu = user_map.get(ed)
                    editor_names.append((eu.full_name or eu.email) if eu else ed)
                ok, _ = _classify_segment_review_eligibility(s, judged_seg_ids, needs_rework_ids)
                if ok:
                    elig_count += 1
                if s.status == "in_review":
                    in_rev_count += 1
                    rid = owner_by_seg.get(s.id)
                    if rid:
                        rev_in_rev_idx.setdefault(rid, []).append(idx_map[s.id])
                    else:
                        unassigned_in_rev += 1
                elif s.status == "accepted":
                    acc_count += 1
                elif s.status == "editing" and ok:
                    judged_edit_count += 1
                elif s.status == "approved":
                    appr_count += 1
                    lr = latest_review_by_seg.get(s.id)
                    if lr and lr.decision == "approve":
                        rev_appr_idx.setdefault(lr.reviewer_id, []).append(idx_map[s.id])

            alloc_rids = sorted(
                set(rev_in_rev_idx.keys()) | set(rev_appr_idx.keys()),
                key=lambda rid: min(
                    (rev_in_rev_idx.get(rid) or []) + (rev_appr_idx.get(rid) or [])
                ),
            )
            alloc_briefs: list[ReviewerAssignmentBrief] = []
            for rid in alloc_rids:
                ir_list = rev_in_rev_idx.get(rid, [])
                ap_list = rev_appr_idx.get(rid, [])
                all_idx = sorted(set(ir_list) | set(ap_list))
                ru = user_map.get(rid)
                alloc_briefs.append(
                    ReviewerAssignmentBrief(
                        reviewer_id=rid,
                        reviewer_name=(ru.full_name or ru.email) if ru else rid,
                        reviewer_email=ru.email if ru else "",
                        segment_count=len(all_idx),
                        in_review_count=len(ir_list),
                        approved_count=len(ap_list),
                        segment_ranges=_format_segment_ranges(all_idx),
                    )
                )
            dispatch_files.append(
                ReviewFileDispatchRow(
                    audio_id=a.id,
                    audio_name=a.name,
                    total_segments=len(segs),
                    labeled_eligible_count=elig_count,
                    in_review_count=in_rev_count,
                    unassigned_in_review_count=unassigned_in_rev,
                    accepted_count=acc_count,
                    judged_editing_count=judged_edit_count,
                    approved_count=appr_count,
                    editors=editor_names,
                    reviewer_allocations=alloc_briefs,
                )
            )

        # Batch overview & scoped annotator progress (ONLY files that entered review)
        batches: list[ReviewBatchOverviewRow] = []
        annotator_files_map: dict[str, list[AnnotatorFileProgress]] = {}
        for a in audios:
            segs = all_segs_by_audio[a.id]
            s_map = submitter_by_audio[a.id]
            idx_map = seg_index_by_audio[a.id]
            by_ed: dict[str, list[Segment]] = {}
            for s in segs:
                if s.status in {"accepted", "in_review", "approved"} or s.id in reviewed_seg_ids:
                    ed = s_map.get(s.id) or ""
                    if ed:
                        by_ed.setdefault(ed, []).append(s)

            for ed, ed_segs in by_ed.items():
                eu = user_map.get(ed)
                stats = self._compute_batch_stats(
                    audio_id=a.id,
                    editor_id=ed,
                    editor_name=(eu.full_name or eu.email) if eu else ed,
                    cluster_segs=ed_segs,
                    threshold_pct=cfg["reject_threshold"],
                    reviewed_seg_ids=reviewed_seg_ids,
                    rejected_seg_ids=rejected_seg_ids,
                )
                active_review_count = (
                    stats.in_review_count + stats.approved_count + stats.rejected_count
                )
                if active_review_count == 0:
                    continue
                unassigned_in_rev = sum(
                    1
                    for s in ed_segs
                    if s.status == "in_review" and s.id not in owner_by_seg
                )
                rev_in_rev_map: dict[str, list[int]] = {}
                rev_appr_map: dict[str, list[int]] = {}
                for s in ed_segs:
                    if s.status == "in_review" and s.id in owner_by_seg:
                        rev_in_rev_map.setdefault(owner_by_seg[s.id], []).append(idx_map[s.id])
                    elif s.status == "approved":
                        lr = latest_review_by_seg.get(s.id)
                        if lr and lr.decision == "approve":
                            rev_appr_map.setdefault(lr.reviewer_id, []).append(idx_map[s.id])
                brief_rids = sorted(set(rev_in_rev_map.keys()) | set(rev_appr_map.keys()))
                briefs = [
                    ReviewerAssignmentBrief(
                        reviewer_id=rid,
                        reviewer_name=(
                            user_map[rid].full_name or user_map[rid].email
                            if rid in user_map
                            else rid
                        ),
                        reviewer_email=user_map[rid].email if rid in user_map else "",
                        segment_count=len(
                            set(rev_in_rev_map.get(rid, [])) | set(rev_appr_map.get(rid, []))
                        ),
                        in_review_count=len(rev_in_rev_map.get(rid, [])),
                        approved_count=len(rev_appr_map.get(rid, [])),
                        segment_ranges=_format_segment_ranges(
                            sorted(
                                set(rev_in_rev_map.get(rid, []))
                                | set(rev_appr_map.get(rid, []))
                            )
                        ),
                    )
                    for rid in brief_rids
                ]
                batches.append(
                    ReviewBatchOverviewRow(
                        audio_id=a.id,
                        audio_name=a.name,
                        editor_id=ed,
                        editor_name=(eu.full_name or eu.email) if eu else ed,
                        editor_email=eu.email if eu else "",
                        total_segments=stats.total_segments,
                        accepted_count=stats.accepted_count,
                        in_review_count=stats.in_review_count,
                        approved_count=stats.approved_count,
                        rejected_count=stats.rejected_count,
                        unassigned_in_review_count=unassigned_in_rev,
                        reject_rate_pct=stats.reject_rate_pct,
                        reject_threshold_pct=stats.reject_threshold_pct,
                        escalated_100pct=stats.escalated_100pct,
                        reviewers=briefs,
                    )
                )
                annotator_files_map.setdefault(ed, []).append(
                    AnnotatorFileProgress(
                        audio_id=a.id,
                        audio_name=a.name,
                        in_review_count=stats.in_review_count,
                        approved_count=stats.approved_count,
                        rejected_count=stats.rejected_count,
                        accepted_count=stats.accepted_count,
                        total_reviewed_or_pending=active_review_count,
                        reject_rate_pct=stats.reject_rate_pct,
                        reject_threshold_pct=stats.reject_threshold_pct,
                        escalated_100pct=stats.escalated_100pct,
                        unassigned_in_review_count=unassigned_in_rev,
                        reviewers=briefs,
                    )
                )

        annotator_progress: list[AnnotatorProgressRow] = []
        for ed, files in sorted(
            annotator_files_map.items(),
            key=lambda kv: (
                (user_map[kv[0]].full_name or user_map[kv[0]].email)
                if kv[0] in user_map
                else kv[0]
            ).lower(),
        ):
            eu = user_map.get(ed)
            tot_ir = sum(f.in_review_count for f in files)
            tot_ap = sum(f.approved_count for f in files)
            tot_rj = sum(f.rejected_count for f in files)
            tot_sampled = tot_ir + tot_ap + tot_rj
            annotator_progress.append(
                AnnotatorProgressRow(
                    user_id=ed,
                    full_name=(eu.full_name or eu.email) if eu else ed,
                    email=eu.email if eu else "",
                    total_in_review=tot_ir,
                    total_approved=tot_ap,
                    total_rejected=tot_rj,
                    reject_rate_pct=round((tot_rj / tot_sampled) * 100.0, 1)
                    if tot_sampled > 0
                    else 0.0,
                    files=files,
                )
            )

        # Locked segments (approved / accepted) available for Admin reopen
        locked_segs = [
            s
            for segs in all_segs_by_audio.values()
            for s in segs
            if s.status in {"approved", "accepted"}
        ]
        tr_text_map: dict[str, str] = {}
        if locked_segs:
            tr_ids = [s.current_transcript_id for s in locked_segs if s.current_transcript_id]
            if tr_ids:
                for tr in (
                    self.db.execute(select(Transcript).where(Transcript.id.in_(tr_ids)))
                    .scalars()
                    .all()
                ):
                    tr_text_map[tr.id] = tr.text

        locked_rows = [
            ReopenableSegmentRow(
                segment_id=s.id,
                audio_id=s.audio_id,
                audio_name=audio_map[s.audio_id].name,
                seg_index=seg_index_by_audio[s.audio_id][s.id],
                start_ms=s.start_ms,
                end_ms=s.end_ms,
                status=s.status,
                priority=s.priority,
                current_text=tr_text_map.get(s.current_transcript_id)
                if s.current_transcript_id
                else None,
                editor_name=(
                    user_map[submitter_by_audio[s.audio_id][s.id]].full_name
                    or user_map[submitter_by_audio[s.audio_id][s.id]].email
                )
                if submitter_by_audio[s.audio_id].get(s.id) in user_map
                else None,
                latest_reviewer_name=(
                    user_map[latest_review_by_seg[s.id].reviewer_id].full_name
                    or user_map[latest_review_by_seg[s.id].reviewer_id].email
                )
                if s.id in latest_review_by_seg
                and latest_review_by_seg[s.id].reviewer_id in user_map
                else None,
                latest_reviewed_at=ensure_utc(latest_review_by_seg[s.id].created_at)
                if s.id in latest_review_by_seg
                else None,
            )
            for s in locked_segs[:200]
        ]

        return ReviewOverviewResponse(
            project_id=project_id,
            review_sampling=cfg,
            reviewer_workloads=workloads,
            annotator_progress=annotator_progress,
            dispatch_files=dispatch_files,
            batches=batches,
            locked_segments=locked_rows,
        )

    def list_dispatch_audio_segments(
        self,
        *,
        project_id: str,
        audio_id: str,
    ) -> list[ReviewDispatchSegmentRow]:
        self._require_project(project_id)
        audio = self.db.get(AudioFile, audio_id)
        if audio is None or audio.project_id != project_id:
            raise AudioNotFoundError(f"Audio not found in project: {audio_id}")

        segs, idx_map = self._ordered_audio_segments(audio_id)
        if not segs:
            return []
        seg_ids = [s.id for s in segs]
        submitter_map = self._segment_submitter_map(audio_id, segs)
        latest_reviews = self._load_latest_reviews_by_seg(seg_ids)
        needs_rework_ids = compute_needs_rework_ids(self.db, segs)

        judgements = (
            self.db.execute(
                select(AsrJudgement)
                .where(AsrJudgement.segment_id.in_(seg_ids))
                .order_by(AsrJudgement.created_at.desc())
            )
            .scalars()
            .all()
        )
        judgement_by_seg: dict[str, AsrJudgement] = {}
        for j in judgements:
            judgement_by_seg.setdefault(j.segment_id, j)
        judged_seg_ids = set(judgement_by_seg.keys())

        trs = (
            self.db.execute(
                select(Transcript)
                .where(Transcript.segment_id.in_(seg_ids))
                .order_by(Transcript.created_at.desc())
            )
            .scalars()
            .all()
        )
        asr_by_seg: dict[str, str] = {}
        tr_by_id: dict[str, str] = {}
        for tr in trs:
            tr_by_id[tr.id] = tr.text
            if tr.source == "asr" and tr.segment_id not in asr_by_seg:
                asr_by_seg[tr.segment_id] = tr.text

        review_tasks = (
            self.db.execute(
                select(Task).where(Task.audio_id == audio_id, Task.type == "review")
            )
            .scalars()
            .all()
        )
        task_owner_by_seg: dict[str, str] = {}
        for t in review_tasks:
            for sid in t.segment_ids or []:
                task_owner_by_seg[sid] = t.assignee_id

        user_ids: set[str] = set(submitter_map.values())
        user_ids.update(task_owner_by_seg.values())
        user_ids.update(r.reviewer_id for r in latest_reviews.values())
        user_map: dict[str, User] = {}
        if user_ids:
            user_map = {
                u.id: u
                for u in self.db.execute(select(User).where(User.id.in_(user_ids))).scalars().all()
            }

        rows: list[ReviewDispatchSegmentRow] = []
        for s in segs:
            ed_id = submitter_map.get(s.id)
            ed_u = user_map.get(ed_id) if ed_id else None
            lr = latest_reviews.get(s.id)
            rev_id = task_owner_by_seg.get(s.id)
            if s.status == "approved" and lr and lr.decision == "approve":
                rev_id = lr.reviewer_id
            rev_u = user_map.get(rev_id) if rev_id else None
            eligible, reason = _classify_segment_review_eligibility(
                s, judged_seg_ids, needs_rework_ids
            )
            cur_text = (
                tr_by_id.get(s.current_transcript_id)
                if s.current_transcript_id
                else asr_by_seg.get(s.id)
            )
            j = judgement_by_seg.get(s.id)
            rows.append(
                ReviewDispatchSegmentRow(
                    segment_id=s.id,
                    audio_id=audio_id,
                    seg_index=idx_map[s.id],
                    start_ms=s.start_ms,
                    end_ms=s.end_ms,
                    priority=s.priority,
                    status=s.status,
                    verdict=j.verdict if j else None,
                    current_text=cur_text,
                    asr_text=asr_by_seg.get(s.id),
                    editor_id=ed_id,
                    editor_name=(ed_u.full_name or ed_u.email) if ed_u else None,
                    editor_email=ed_u.email if ed_u else None,
                    reviewer_id=rev_id if s.status in {"in_review", "approved"} else None,
                    reviewer_name=(rev_u.full_name or rev_u.email)
                    if rev_u and s.status in {"in_review", "approved"}
                    else None,
                    reviewer_email=rev_u.email
                    if rev_u and s.status in {"in_review", "approved"}
                    else None,
                    needs_rework=s.id in needs_rework_ids,
                    review_eligible=eligible,
                    ineligible_reason=reason,
                )
            )
        return rows

    def dispatch_reviews(
        self,
        *,
        project_id: str,
        body: DispatchReviewRequest,
        actor: User,
    ) -> DispatchReviewResponse:
        """Manually pick or auto-split segments evenly across Reviewers via cumulative load."""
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
        audio_map = {a.id: a for a in audios}
        if body.audio_ids:
            req_aids = set(body.audio_ids)
            missing = req_aids - set(audio_map.keys())
            if missing:
                raise AudioNotFoundError(
                    f"Audio not found in project: {sorted(missing)[0]}"
                )
            selected_audios = [a for a in audios if a.id in req_aids]
        else:
            selected_audios = list(audios)

        all_segs_by_audio: dict[str, list[Segment]] = {}
        seg_index_by_audio: dict[str, dict[str, int]] = {}
        submitter_by_audio: dict[str, dict[str, str]] = {}
        candidate_segs: list[Segment] = []
        all_seg_ids: list[str] = []
        for a in selected_audios:
            segs, idx_map = self._ordered_audio_segments(a.id)
            all_segs_by_audio[a.id] = segs
            seg_index_by_audio[a.id] = idx_map
            submitter_by_audio[a.id] = self._segment_submitter_map(a.id, segs)
            candidate_segs.extend(segs)
            all_seg_ids.extend(s.id for s in segs)

        needs_rework_ids = (
            compute_needs_rework_ids(self.db, candidate_segs) if candidate_segs else set()
        )
        judged_seg_ids: set[str] = set()
        if all_seg_ids:
            judged_seg_ids = set(
                self.db.execute(
                    select(AsrJudgement.segment_id).where(
                        AsrJudgement.segment_id.in_(all_seg_ids)
                    )
                )
                .scalars()
                .all()
            )

        existing_review_tasks = (
            self.db.execute(
                select(Task).where(Task.project_id == project_id, Task.type == "review")
            )
            .scalars()
            .all()
        )
        owner_by_seg: dict[str, str] = {}
        for t in existing_review_tasks:
            for sid in t.segment_ids or []:
                owner_by_seg[sid] = t.assignee_id

        req_seg_ids = set(body.segment_ids or [])
        if req_seg_ids:
            # Explicit segment selection overrides audio scope filtering
            target_segs = [
                s
                for s in candidate_segs
                if s.id in req_seg_ids
                and _classify_segment_review_eligibility(s, judged_seg_ids, needs_rework_ids)[0]
            ]
        else:
            target_segs = []
            for s in candidate_segs:
                ok, _ = _classify_segment_review_eligibility(s, judged_seg_ids, needs_rework_ids)
                if not ok:
                    continue
                if body.scope == "in_review" and s.status != "in_review":
                    continue
                if body.only_unassigned and s.status == "in_review" and s.id in owner_by_seg:
                    continue
                target_segs.append(s)

        reviewer_ids = list(dict.fromkeys(body.reviewer_ids))

        # Unassign mode
        if not reviewer_ids:
            to_unassign = [s for s in target_segs if s.status == "in_review"]
            if not to_unassign:
                raise ReviewConflictError("Không có đoạn 'in_review' nào để gỡ Reviewer.")
            moving_ids = {s.id for s in to_unassign}
            affected_aids = {s.audio_id for s in to_unassign}
            for task in existing_review_tasks:
                kept = [sid for sid in (task.segment_ids or []) if sid not in moving_ids]
                if len(kept) != len(task.segment_ids or []):
                    if kept:
                        task.segment_ids = kept
                    else:
                        self.db.delete(task)
            self.db.flush()
            for aid in affected_aids:
                self._sync_review_tasks_and_audio_status(audio_map[aid])
            self.db.add(
                AuditLog(
                    user_id=actor.id,
                    project_id=project_id,
                    entity="review",
                    entity_id=project_id,
                    action="review:unassign",
                    after={"unassigned_count": len(to_unassign)},
                )
            )
            self.db.commit()
            return DispatchReviewResponse(
                project_id=project_id,
                unassigned_count=len(to_unassign),
            )

        if not target_segs:
            raise ReviewConflictError("Không có đoạn hợp lệ nào để phân công duyệt.")

        # Validate reviewers
        user_by_id: dict[str, User] = {}
        for uid in reviewer_ids:
            u = self.db.get(User, uid)
            if u is None or not u.active:
                raise ValueError(f"Reviewer ({uid}) không tồn tại hoặc đã bị khóa.")
            if not u.is_super_admin:
                upr = (
                    self.db.execute(
                        select(UserProjectRole).where(
                            UserProjectRole.project_id == project_id,
                            UserProjectRole.user_id == uid,
                        )
                    ).scalar_one_or_none()
                )
                if upr is None or upr.role not in {"reviewer", "admin"}:
                    raise ReviewForbiddenError(
                        f"{u.email} không có vai trò Reviewer/Admin trong project này."
                    )
            user_by_id[uid] = u

        # Enforce anti-self-review per segment
        assignable: list[tuple[Segment, tuple[str, ...]]] = []
        skipped_self = 0
        for s in target_segs:
            ed_id = submitter_by_audio[s.audio_id].get(s.id) or s.last_editor_id
            elig_uids = tuple(uid for uid in reviewer_ids if uid != ed_id)
            if not elig_uids:
                skipped_self += 1
                continue
            assignable.append((s, elig_uids))

        if not assignable:
            raise ReviewForbiddenError(
                "Không thể giao duyệt vì tất cả đoạn đã chọn đều do chính Reviewer "
                "đã chọn gán nhãn (chặn tự duyệt)."
            )

        # Detach ONLY assignable segments from existing review tasks so rebalance is clean
        assignable_ids = {s.id for s, _ in assignable}
        for task in existing_review_tasks:
            kept = [sid for sid in (task.segment_ids or []) if sid not in assignable_ids]
            if len(kept) != len(task.segment_ids or []):
                if kept:
                    task.segment_ids = kept
                else:
                    self.db.delete(task)
        self.db.flush()

        # Re-read cumulative loads (still counts all historical Reviews + untouched open tasks!)
        loads = self._compute_cumulative_review_loads(project_id, reviewer_ids)

        # Group by (audio_id, eligible_uids) while preserving order
        groups: dict[tuple[str, tuple[str, ...]], list[Segment]] = {}
        for s, elig_uids in assignable:
            groups.setdefault((s.audio_id, elig_uids), []).append(s)

        promoted_count = 0
        affected_aids: set[str] = set()
        new_by_audio_rev: dict[tuple[str, str], list[str]] = {}
        summary_by_rev: dict[str, int] = {}
        ranges_by_rev: dict[str, list[str]] = {}

        for (aid, elig_uids), grp_segs in groups.items():
            affected_aids.add(aid)
            ordered = sorted(grp_segs, key=lambda x: (x.start_ms, x.id))
            quotas: dict[str, int] = {uid: 0 for uid in elig_uids}
            for _ in ordered:
                winner = min(elig_uids, key=lambda uid: (loads.get(uid, 0), uid))
                quotas[winner] += 1
                loads[winner] = loads.get(winner, 0) + 1

            idx_map = seg_index_by_audio[aid]
            cursor = 0
            for uid in elig_uids:
                q = quotas[uid]
                if q <= 0:
                    continue
                chunk = ordered[cursor : cursor + q]
                cursor += q
                for cs in chunk:
                    if cs.status != "in_review":
                        cs.status = "in_review"
                        cs.version += 1
                        promoted_count += 1
                new_by_audio_rev.setdefault((aid, uid), []).extend(cs.id for cs in chunk)
                summary_by_rev[uid] = summary_by_rev.get(uid, 0) + len(chunk)
                c_indices = sorted(idx_map[cs.id] for cs in chunk if cs.id in idx_map)
                ranges_by_rev.setdefault(uid, []).extend(_format_segment_ranges(c_indices))

        # Upsert review Tasks for each (audio_id, reviewer_id)
        remaining_tasks = (
            self.db.execute(
                select(Task).where(
                    Task.project_id == project_id,
                    Task.type == "review",
                    Task.audio_id.in_(list(affected_aids)),
                )
            )
            .scalars()
            .all()
        )
        task_map = {(t.audio_id, t.assignee_id): t for t in remaining_tasks}
        for (aid, uid), sids in new_by_audio_rev.items():
            idx_map = seg_index_by_audio[aid]
            task = task_map.get((aid, uid))
            if task is None:
                ordered_sids = sorted(
                    dict.fromkeys(sids), key=lambda sid: idx_map.get(sid, 999999)
                )
                self.db.add(
                    Task(
                        project_id=project_id,
                        audio_id=aid,
                        assignee_id=uid,
                        type="review",
                        segment_ids=ordered_sids,
                        state="todo",
                    )
                )
            else:
                merged = list(dict.fromkeys(list(task.segment_ids or []) + sids))
                merged.sort(key=lambda sid: idx_map.get(sid, 999999))
                task.segment_ids = merged
                task.state = "todo"

        for aid in affected_aids:
            self._sync_review_tasks_and_audio_status(audio_map[aid])

        briefs = [
            ReviewerAssignmentBrief(
                reviewer_id=uid,
                reviewer_name=user_by_id[uid].full_name or user_by_id[uid].email,
                reviewer_email=user_by_id[uid].email,
                segment_count=cnt,
                in_review_count=cnt,
                segment_ranges=ranges_by_rev.get(uid, []),
            )
            for uid, cnt in summary_by_rev.items()
        ]
        self.db.add(
            AuditLog(
                user_id=actor.id,
                project_id=project_id,
                entity="review",
                entity_id=project_id,
                action="review:dispatch",
                after={
                    "dispatched_count": len(assignable),
                    "promoted_count": promoted_count,
                    "skipped_self_review_count": skipped_self,
                    "reviewer_ids": reviewer_ids,
                },
            )
        )
        self.db.commit()
        return DispatchReviewResponse(
            project_id=project_id,
            dispatched_count=len(assignable),
            promoted_count=promoted_count,
            skipped_self_review_count=skipped_self,
            assignments=briefs,
        )

    def reassign_reviews(
        self,
        *,
        project_id: str,
        body: ReassignReviewRequest,
        actor: User,
    ) -> ReassignReviewResponse:
        audio = self.db.get(AudioFile, body.audio_id)
        if audio is None or audio.project_id != project_id:
            raise AudioNotFoundError(f"Audio not found in project: {body.audio_id}")

        all_segs, seg_index_map = self._ordered_audio_segments(audio.id)
        submitter_map = self._segment_submitter_map(audio.id, all_segs)

        req_seg_ids = set(body.segment_ids or [])
        target_segs = [
            s
            for s in all_segs
            if s.status == "in_review"
            and (not req_seg_ids or s.id in req_seg_ids)
            and (not body.editor_id or submitter_map.get(s.id) == body.editor_id)
        ]
        if not target_segs:
            raise ReviewConflictError("Không có đoạn 'in_review' nào khớp điều kiện đổi Reviewer.")

        reviewer_ids = list(dict.fromkeys(body.reviewer_ids))
        target_users: list[User] = []
        target_seg_editors = {
            submitter_map.get(s.id) or s.last_editor_id for s in target_segs
        }
        for uid in reviewer_ids:
            u = self.db.get(User, uid)
            if u is None or not u.active:
                raise ValueError(f"Reviewer ({uid}) không tồn tại hoặc đã bị khóa.")
            if not u.is_super_admin:
                upr = (
                    self.db.execute(
                        select(UserProjectRole).where(
                            UserProjectRole.project_id == project_id,
                            UserProjectRole.user_id == uid,
                        )
                    ).scalar_one_or_none()
                )
                if upr is None or upr.role not in {"reviewer", "admin"}:
                    raise ReviewForbiddenError(
                        f"{u.email} không có vai trò Reviewer/Admin trong project này."
                    )
            if u.id in target_seg_editors:
                raise ReviewForbiddenError(
                    f"Không thể giao đoạn cho {u.email} vì người này chính là người sửa."
                )
            target_users.append(u)

        moving_ids = {s.id for s in target_segs}
        existing_tasks = (
            self.db.execute(
                select(Task).where(Task.audio_id == audio.id, Task.type == "review")
            )
            .scalars()
            .all()
        )
        for task in existing_tasks:
            kept = [sid for sid in (task.segment_ids or []) if sid not in moving_ids]
            if len(kept) != len(task.segment_ids or []):
                if kept:
                    task.segment_ids = kept
                else:
                    self.db.delete(task)
        self.db.flush()

        briefs = self._assign_review_segments_fairly(
            project_id=project_id,
            audio_id=audio.id,
            segments=target_segs,
            candidates=target_users,
            seg_index_map=seg_index_map,
        )
        self._sync_review_tasks_and_audio_status(audio)
        self.db.add(
            AuditLog(
                user_id=actor.id,
                project_id=project_id,
                entity="audio_file",
                entity_id=audio.id,
                action="review:reassign",
                after={
                    "reassigned_count": len(target_segs),
                    "reviewer_ids": reviewer_ids,
                },
            )
        )
        self.db.commit()
        return ReassignReviewResponse(
            project_id=project_id,
            reassigned_count=len(target_segs),
            assignments=briefs,
        )

    def reopen_segment(
        self,
        *,
        segment_id: str,
        actor: User,
    ) -> ReopenSegmentResponse:
        seg = self.db.get(Segment, segment_id)
        if seg is None or seg.superseded:
            raise ReviewNotFoundError(f"Không tìm thấy đoạn: {segment_id}")
        audio = self.db.get(AudioFile, seg.audio_id)
        if audio is None:
            raise AudioNotFoundError(f"Audio not found: {seg.audio_id}")
        if seg.status not in {"approved", "accepted"}:
            raise ReviewConflictError(
                f"Chỉ mở khóa được đoạn 'approved' hoặc 'accepted' (hiện tại: '{seg.status}')."
            )

        prev_status = seg.status
        seg.status = "editing"
        seg.version += 1

        all_segs, seg_index_map = self._ordered_audio_segments(audio.id)
        submitter_map = self._segment_submitter_map(audio.id, all_segs)
        owner_id = submitter_map.get(seg.id) or seg.last_editor_id
        if owner_id:
            ann_task = (
                self.db.execute(
                    select(Task).where(
                        Task.audio_id == audio.id,
                        Task.assignee_id == owner_id,
                        Task.type == "annotate",
                    )
                ).scalar_one_or_none()
            )
            if ann_task is not None:
                ann_task.state = "todo"
                if ann_task.segment_ids and seg.id not in ann_task.segment_ids:
                    ann_task.segment_ids = sorted(
                        [*ann_task.segment_ids, seg.id],
                        key=lambda sid: seg_index_map.get(sid, 999999),
                    )
            else:
                self.db.add(
                    Task(
                        project_id=audio.project_id,
                        audio_id=audio.id,
                        assignee_id=owner_id,
                        type="annotate",
                        segment_ids=[seg.id],
                        state="todo",
                    )
                )

        self._sync_review_tasks_and_audio_status(audio)
        self.db.add(
            AuditLog(
                user_id=actor.id,
                project_id=audio.project_id,
                entity="segment",
                entity_id=seg.id,
                action="reopen",
                before={"status": prev_status},
                after={"status": "editing"},
            )
        )
        self.db.commit()
        return ReopenSegmentResponse(
            segment_id=seg.id,
            audio_id=audio.id,
            status=seg.status,
            version=seg.version,
        )
