"""Cross-review REST router: queue, approve/quick-fix/reject, overview, reassign, reopen."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from voice_api.api.deps import (
    ADMIN_ROLES,
    get_current_user,
    require_project_roles,
)
from voice_api.db.models import AudioFile, Segment, User
from voice_api.db.session import get_db
from voice_api.services.ingest import AudioNotFoundError, ProjectNotFoundError
from voice_api.services.reviews import (
    DispatchReviewRequest,
    DispatchReviewResponse,
    ReassignReviewRequest,
    ReassignReviewResponse,
    ReopenSegmentResponse,
    ReviewConflictError,
    ReviewCreateRequest,
    ReviewDecisionResponse,
    ReviewDispatchSegmentRow,
    ReviewForbiddenError,
    ReviewNotFoundError,
    ReviewOverviewResponse,
    ReviewQueueResponse,
    ReviewService,
)

router = APIRouter(tags=["reviews"])

REVIEWER_ROLES = {"super_admin", "admin", "reviewer"}


@router.get(
    "/projects/{project_id}/reviews/queue",
    response_model=ReviewQueueResponse,
    summary="Hàng đợi các đoạn chờ duyệt chéo (Admin thấy cả project trừ đoạn tự sửa)",
)
def get_review_queue(
    project_id: str,
    audio_id: Annotated[str | None, Query()] = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ReviewQueueResponse:
    role = require_project_roles(db, current_user, project_id, REVIEWER_ROLES)
    try:
        return ReviewService(db).get_review_queue(
            project_id=project_id,
            actor=current_user,
            actor_role=role,
            audio_id=audio_id,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/reviews",
    response_model=ReviewDecisionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Approve, Sửa nhanh & Approve, hoặc Reject (kèm lý do & kiểm tra ngưỡng 20%)",
)
def create_review(
    body: ReviewCreateRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ReviewDecisionResponse:
    seg = db.get(Segment, body.segment_id)
    if seg is None or seg.superseded:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Không tìm thấy đoạn: {body.segment_id}",
        )
    audio = db.get(AudioFile, seg.audio_id)
    if audio is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Không tìm thấy file audio: {seg.audio_id}",
        )
    actor_role = require_project_roles(db, current_user, audio.project_id, REVIEWER_ROLES)
    try:
        return ReviewService(db).submit_review(
            body=body,
            actor=current_user,
            actor_role=actor_role,
        )
    except ReviewNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ReviewForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ReviewConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/reviews/overview",
    response_model=ReviewOverviewResponse,
    summary="Tổng quan tải Reviewer theo tổng tích lũy, tỉ lệ Reject & đoạn khóa (Admin)",
)
def get_review_overview(
    project_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ReviewOverviewResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return ReviewService(db).get_review_overview(project_id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/reviews/audio/{audio_id}/segments",
    response_model=list[ReviewDispatchSegmentRow],
    summary="Danh sách đoạn trong file kèm trạng thái đủ điều kiện điều phối duyệt (Admin)",
)
def list_dispatch_audio_segments(
    project_id: str,
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> list[ReviewDispatchSegmentRow]:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return ReviewService(db).list_dispatch_audio_segments(
            project_id=project_id,
            audio_id=audio_id,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/reviews:dispatch",
    response_model=DispatchReviewResponse,
    summary="Chọn đoạn cần duyệt hoặc tự động chia đều theo tải tích lũy (Admin)",
)
def dispatch_reviews(
    project_id: str,
    body: DispatchReviewRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> DispatchReviewResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return ReviewService(db).dispatch_reviews(
            project_id=project_id,
            body=body,
            actor=current_user,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ReviewForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ReviewConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/reviews:reassign",
    response_model=ReassignReviewResponse,
    summary="Admin đổi / chia lại các đoạn chờ duyệt sang Reviewer khác (chặn tự duyệt)",
)
def reassign_reviews(
    project_id: str,
    body: ReassignReviewRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ReassignReviewResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return ReviewService(db).reassign_reviews(
            project_id=project_id,
            body=body,
            actor=current_user,
        )
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ReviewForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ReviewConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post(
    "/segments/{segment_id}:reopen",
    response_model=ReopenSegmentResponse,
    summary="Admin mở khóa đoạn approved / accepted quay về editing",
)
def reopen_segment(
    segment_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ReopenSegmentResponse:
    seg = db.get(Segment, segment_id)
    if seg is None or seg.superseded:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Không tìm thấy đoạn: {segment_id}",
        )
    audio = db.get(AudioFile, seg.audio_id)
    if audio is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Không tìm thấy file audio: {seg.audio_id}",
        )
    require_project_roles(db, current_user, audio.project_id, ADMIN_ROLES)
    try:
        return ReviewService(db).reopen_segment(segment_id=segment_id, actor=current_user)
    except ReviewNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ReviewConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
