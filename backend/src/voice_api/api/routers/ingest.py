"""Real media ingest, audio listing, segments/speakers, upload, and pipeline rerun endpoints."""

from __future__ import annotations

import hmac
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.orm import Session

from voice_api.api.deps import (
    ADMIN_ROLES,
    ALL_PROJECT_ROLES,
    get_assigned_segment_ids,
    get_current_user,
    get_user_project_roles,
    require_audio_access,
    require_project_roles,
)
from voice_api.core.config import Settings, get_settings
from voice_api.db.models import Project, User
from voice_api.db.session import get_db
from voice_api.services.ingest import (
    AssignFolderRequest,
    AssignFolderResponse,
    AudioFileDetailResponse,
    AudioFileIdsResponse,
    AudioFilePageResponse,
    AudioNotFoundError,
    BatchDeleteAudioRequest,
    BatchDeleteAudioResponse,
    DeleteAudioResponse,
    DropzoneDisabledError,
    DuplicateMediaError,
    IngestService,
    IngestSyncRequest,
    IngestSyncResponse,
    MinioSyncRequest,
    ProjectNotFoundError,
    ProjectSegmentPoolResponse,
    RenameFolderRequest,
    RenameFolderResponse,
    RetryFailedPipelineRequest,
    RetryFailedPipelineResponse,
    SegmentDetailResponse,
    VadRerunBlockedError,
)
from voice_api.services.pipeline_runner import submit_pipeline_job, wake_pipeline_dispatcher
from voice_api.services.storage import MinioStorageService, get_storage_service

router = APIRouter(tags=["ingest"])


def get_ingest_service(
    db: Annotated[Session, Depends(get_db)],
    storage: Annotated[MinioStorageService, Depends(get_storage_service)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> IngestService:
    return IngestService(db=db, storage=storage, settings=settings)


@router.get("/projects", summary="Danh sách project hiện có theo quyền")
def list_projects(
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Annotated[Session, Depends(get_db)] = ...,  # type: ignore[assignment]
) -> list[dict[str, Any]]:
    if current_user.is_super_admin:
        rows = db.execute(select(Project).order_by(Project.created_at.asc())).scalars().all()
    else:
        roles_map = get_user_project_roles(db, current_user)
        if not roles_map:
            return []
        rows = (
            db.execute(
                select(Project)
                .where(Project.id.in_(list(roles_map.keys())))
                .order_by(Project.created_at.asc())
            )
            .scalars()
            .all()
        )
    return [
        {
            "id": p.id,
            "name": p.name,
            "purposes": p.purposes,
            "label_schema": p.label_schema,
            "cut_params": p.cut_params,
            "review_sampling": p.review_sampling,
            "model_config": p.model_config,
            "guideline_url": p.guideline_url,
        }
        for p in rows
    ]


@router.get(
    "/projects/{project_id}/audio/page",
    response_model=AudioFilePageResponse,
    summary="Danh sách file audio/video phân trang server-side kèm KPI & tổng hợp thư mục",
)
def list_project_audio_page(
    project_id: str,
    folder_name: Annotated[str | None, Query()] = None,
    status_filter: Annotated[str, Query(alias="status")] = "all",
    q: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 15,
    offset: Annotated[int, Query(ge=0)] = 0,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> AudioFilePageResponse:
    role = require_project_roles(db, current_user, project_id, ALL_PROJECT_ROLES)
    assignee_filter = None if role in ADMIN_ROLES else current_user.id
    try:
        return service.list_project_audio_page(
            project_id,
            folder_name=folder_name,
            status_filter=status_filter,
            q=q,
            limit=limit,
            offset=offset,
            assignee_id=assignee_filter,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/audio/ids",
    response_model=AudioFileIdsResponse,
    summary="Trả về danh sách ID file khớp bộ lọc (phục vụ Chọn tất cả / STT xuyên trang)",
)
def list_project_audio_ids(
    project_id: str,
    folder_name: Annotated[str | None, Query()] = None,
    status_filter: Annotated[str, Query(alias="status")] = "all",
    q: Annotated[str | None, Query()] = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> AudioFileIdsResponse:
    role = require_project_roles(db, current_user, project_id, ALL_PROJECT_ROLES)
    assignee_filter = None if role in ADMIN_ROLES else current_user.id
    try:
        return service.list_project_audio_ids(
            project_id,
            folder_name=folder_name,
            status_filter=status_filter,
            q=q,
            assignee_id=assignee_filter,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/audio",
    response_model=list[AudioFileDetailResponse],
    summary="Danh sách file audio/video trong project kèm artifacts đã lưu & trạng thái 6 bước",
)
def list_project_audio(
    project_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> list[AudioFileDetailResponse]:
    role = require_project_roles(db, current_user, project_id, ALL_PROJECT_ROLES)
    assignee_filter = None if role in ADMIN_ROLES else current_user.id
    try:
        return service.list_project_audio(project_id, assignee_id=assignee_filter)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/segments",
    response_model=ProjectSegmentPoolResponse,
    summary="Danh sách phẳng toàn bộ đoạn VAD trong project (Segment Pool) để lọc & giao theo đoạn",
)
def list_project_segments(
    project_id: str,
    audio_id: Annotated[str | None, Query()] = None,
    assignee_id: Annotated[str | None, Query()] = None,
    priority: Annotated[str | None, Query()] = None,
    work_state: Annotated[str | None, Query()] = None,
    q: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> ProjectSegmentPoolResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.list_project_segments(
            project_id,
            audio_id=audio_id,
            assignee_id=assignee_id,
            priority=priority,
            work_state=work_state,
            q=q,
            limit=limit,
            offset=offset,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/segments",
    response_model=list[SegmentDetailResponse],
    summary="Danh sách đoạn VAD đã cắt kèm transcript ASR thật từ DB",
)
def list_audio_segments(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> list[SegmentDetailResponse]:
    audio, role = require_audio_access(db, current_user, audio_id)
    allowed_seg_ids = get_assigned_segment_ids(db, current_user, audio, role)
    try:
        return service.list_audio_segments(audio_id, allowed_segment_ids=allowed_seg_ids)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/speakers",
    summary="Danh sách speaker của file audio",
)
def list_audio_speakers(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> list[dict[str, Any]]:
    require_audio_access(db, current_user, audio_id)
    try:
        return service.list_audio_speakers(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/audio",
    response_model=AudioFileDetailResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Upload file/thư mục (stream chunk 1 MiB, hỗ trợ video extract-only) và đẩy pipeline",
)
async def upload_project_audio(
    project_id: str,
    file: Annotated[UploadFile, File()],
    consent_ok: Annotated[bool, Form()] = True,
    folder_name: Annotated[str | None, Form()] = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
) -> AudioFileDetailResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        # Stream directly from SpooledTemporaryFile off the event loop (zero full-RAM buffer).
        detail = await run_in_threadpool(
            service.upload_stream_file,
            project_id,
            file.filename or "",
            file.file,
            consent_ok,
            folder_name,
            current_user.id,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except DuplicateMediaError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    submit_pipeline_job(detail.id, "normalize", settings=settings, storage=storage)
    return detail


@router.post(
    "/projects/{project_id}/audio:set-folder",
    response_model=AssignFolderResponse,
    summary="Gộp nhiều file vào 1 thư mục hoặc gỡ khỏi thư mục (Admin)",
)
def set_audio_folder(
    project_id: str,
    body: AssignFolderRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> AssignFolderResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.assign_folder(project_id, body, actor_id=current_user.id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/folders:rename",
    response_model=RenameFolderResponse,
    summary="Đổi tên thư mục hoặc gỡ nhóm đưa file về ngoài (không xóa file)",
)
def rename_folder(
    project_id: str,
    body: RenameFolderRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> RenameFolderResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.rename_folder(project_id, body, actor_id=current_user.id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.delete(
    "/audio/{audio_id}",
    response_model=DeleteAudioResponse,
    summary="Xóa một file audio/video cùng dữ liệu DB và artifact chuẩn hóa (giữ nguyên Drop-zone)",
)
def delete_audio(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> DeleteAudioResponse:
    require_audio_access(db, current_user, audio_id, require_admin=True)
    try:
        return service.delete_audio(audio_id, actor_id=current_user.id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/audio:batch-delete",
    response_model=BatchDeleteAudioResponse,
    summary="Xóa hàng loạt file audio/video thuộc project (giữ nguyên Drop-zone)",
)
def batch_delete_audio(
    project_id: str,
    body: BatchDeleteAudioRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> BatchDeleteAudioResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.delete_audio_batch(project_id, body.audio_ids, actor_id=current_user.id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/audio/{audio_id}/pipeline:rerun",
    response_model=AudioFileDetailResponse,
    summary="Chạy lại một bước pipeline (chặn bước vad nếu file đã có người sửa)",
)
def rerun_pipeline(
    audio_id: str,
    step: Annotated[str, Query()],
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
) -> AudioFileDetailResponse:
    require_audio_access(db, current_user, audio_id, require_admin=True)
    try:
        detail = service.rerun_pipeline_step(
            audio_id=audio_id, step=step, actor_id=current_user.id
        )
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except VadRerunBlockedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    submit_pipeline_job(audio_id, step, settings=settings, storage=storage)
    return detail


@router.post(
    "/projects/{project_id}/pipeline:retry-failed",
    response_model=RetryFailedPipelineResponse,
    summary="Xếp hàng chạy lại toàn bộ (hoặc nhóm đã chọn) các file bị lỗi từ bước lỗi",
)
def retry_failed_pipeline(
    project_id: str,
    body: RetryFailedPipelineRequest | None = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
) -> RetryFailedPipelineResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    req = body or RetryFailedPipelineRequest()
    try:
        res = service.retry_failed_pipeline(
            project_id=project_id,
            audio_ids=req.audio_ids,
            actor_id=current_user.id,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if res.retried_count > 0:
        wake_pipeline_dispatcher()
    return res


@router.post(
    "/projects/{project_id}/ingest/dropzone:sync",
    response_model=IngestSyncResponse,
    summary="Quét thư mục Drop-zone trên server và đẩy job normalize (audio + video extract-only)",
)
def sync_dropzone(
    project_id: str,
    body: IngestSyncRequest | None = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
) -> IngestSyncResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    req = body or IngestSyncRequest()
    try:
        res = service.sync_dropzone(
            project_id=project_id,
            subdir=req.subdir,
            dry_run=req.dry_run,
            consent_ok=req.consent_ok,
            actor_id=current_user.id,
        )
    except DropzoneDisabledError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    if not req.dry_run and res.audio_ids:
        wake_pipeline_dispatcher()
    return res


@router.post(
    "/projects/{project_id}/ingest/minio:sync",
    response_model=IngestSyncResponse,
    summary="Quét bucket MinIO incoming/<project_id>/ và đẩy job normalize",
)
def sync_minio(
    project_id: str,
    body: MinioSyncRequest | None = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
) -> IngestSyncResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    req = body or MinioSyncRequest()
    try:
        res = service.sync_minio_incoming(
            project_id=project_id,
            prefix=req.prefix,
            dry_run=req.dry_run,
            consent_ok=req.consent_ok,
            actor_id=current_user.id,
        )
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    if not req.dry_run and res.audio_ids:
        wake_pipeline_dispatcher()
    return res


@router.post(
    "/webhooks/minio",
    response_model=IngestSyncResponse,
    summary="Nhận sự kiện s3:ObjectCreated từ MinIO bucket incoming/ (yêu cầu Bearer token)",
)
def minio_webhook(
    payload: Annotated[dict[str, Any], Body()],
    authorization: Annotated[str | None, Header()] = None,
    settings: Settings = Depends(get_settings),  # noqa: B008
    service: IngestService = Depends(get_ingest_service),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
) -> IngestSyncResponse:
    expected = f"Bearer {settings.minio_webhook_token}"
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing MinIO webhook bearer token.",
        )
    res = service.handle_minio_webhook(payload)
    for aid in res.audio_ids:
        submit_pipeline_job(aid, "normalize", settings=settings, storage=storage)
    return res
