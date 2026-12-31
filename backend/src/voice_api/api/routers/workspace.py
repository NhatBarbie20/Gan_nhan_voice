"""Real workspace REST router with API-layer RBAC, signed media/export URLs, and audit trails."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from voice_api.api.deps import (
    ADMIN_ROLES,
    ALL_PROJECT_ROLES,
    get_assigned_segment_ids,
    get_current_user,
    require_any_admin,
    require_audio_access,
    require_audio_media_access,
    require_export_download_access,
    require_project_roles,
    require_segment_access,
)
from voice_api.core.config import Settings, get_settings
from voice_api.db.models import ExportJob, User
from voice_api.db.session import get_db
from voice_api.services.exporter import (
    CreateExportRequest,
    ExportJobResponse,
    ExportNotFoundError,
    ExportService,
)
from voice_api.services.ingest import (
    AudioFileDetailResponse,
    AudioNotFoundError,
    IngestService,
    ProjectNotFoundError,
    SegmentDetailResponse,
)
from voice_api.services.storage import MinioStorageService, get_storage_service
from voice_api.services.workspace import (
    AudioMediaResponse,
    AuditLogEntry,
    ModelRuntimeStatus,
    ProjectStatsResponse,
    ProjectUpdateRequest,
    SegmentLockedError,
    SegmentNotFoundError,
    SegmentPatchRequest,
    SpeakerNotFoundError,
    SpeakerRolePatchRequest,
    SubmitAudioResponse,
    SubmitBlockedError,
    TranscriptSaveRequest,
    VerdictRequest,
    VersionConflictError,
    WorkspaceService,
)

router = APIRouter(tags=["workspace"])


def get_workspace_service(
    db: Annotated[Session, Depends(get_db)],
    storage: Annotated[MinioStorageService, Depends(get_storage_service)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> WorkspaceService:
    return WorkspaceService(db=db, storage=storage, settings=settings)


def get_export_service(
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ExportService:
    return ExportService(db=db, settings=settings)


@router.get(
    "/projects/{project_id}/stats",
    response_model=ProjectStatsResponse,
    summary="Thống kê thật của project (Admin: cả project; Annotator/Reviewer: file được giao)",
)
def project_stats(
    project_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> ProjectStatsResponse:
    role = require_project_roles(db, current_user, project_id, ALL_PROJECT_ROLES)
    assignee_filter = None if role in ADMIN_ROLES else current_user.id
    try:
        return service.get_project_stats(project_id, assignee_id=assignee_filter)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.patch(
    "/projects/{project_id}",
    summary="Cập nhật cấu hình project (label_schema, cut_params, review_sampling, model_config)",
)
def update_project(
    project_id: str,
    body: ProjectUpdateRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> dict[str, Any]:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.update_project(project_id, body, actor_id=current_user.id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/audit-logs",
    response_model=list[AuditLogEntry],
    summary="Audit log thật theo project (Admin / Super admin)",
)
def project_audit_logs(
    project_id: str,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> list[AuditLogEntry]:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    try:
        return service.list_project_audit_logs(project_id, limit=limit)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/models",
    response_model=list[ModelRuntimeStatus],
    summary="Trạng thái thực tế của các engine/model pipeline cục bộ & API",
)
def list_models(
    _actor: User = Depends(require_any_admin),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> list[ModelRuntimeStatus]:
    return service.list_runtime_models()


@router.get(
    "/audio/{audio_id}",
    response_model=AudioFileDetailResponse,
    summary="Chi tiết một file audio/video",
)
def get_audio_detail(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Annotated[Session, Depends(get_db)] = ...,  # type: ignore[assignment]
    storage: Annotated[MinioStorageService, Depends(get_storage_service)] = ...,  # type: ignore[assignment]
    settings: Annotated[Settings, Depends(get_settings)] = ...,  # type: ignore[assignment]
) -> AudioFileDetailResponse:
    require_audio_access(db, current_user, audio_id)
    service = IngestService(db=db, storage=storage, settings=settings)
    try:
        return service.get_audio_detail(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/media",
    response_model=AudioMediaResponse,
    summary="Lấy URL phát audio + peaks (MinIO presigned 15p hoặc local stream kèm token 15p)",
)
def get_audio_media(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> AudioMediaResponse:
    require_audio_access(db, current_user, audio_id)
    try:
        return service.get_audio_media_info(audio_id, user_id=current_user.id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/stream",
    summary="Stream file WAV chuẩn hóa từ local storage (Bearer hoặc signed media token 15p)",
)
def stream_audio(
    audio_id: str,
    _user: User = Depends(require_audio_media_access),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> FileResponse:
    try:
        _audio, wav_path, _peaks = service.resolve_audio_media_paths(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if wav_path is None or not wav_path.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy file audio chuẩn hóa để phát.",
        )
    media_type = "audio/wav" if wav_path.suffix.lower() == ".wav" else "application/octet-stream"
    return FileResponse(path=str(wav_path), media_type=media_type, filename=wav_path.name)


@router.get(
    "/audio/{audio_id}/peaks",
    summary="Lấy dữ liệu peaks.json cho waveform (Bearer hoặc signed media token 15p)",
)
def get_audio_peaks(
    audio_id: str,
    _user: User = Depends(require_audio_media_access),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> dict[str, Any]:
    try:
        audio, _wav, peaks_path = service.resolve_audio_media_paths(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if peaks_path is None or not peaks_path.exists():
        return {"peaks": [], "duration_s": audio.duration_s or 0.0}
    return json.loads(peaks_path.read_text(encoding="utf-8"))


@router.patch(
    "/audio/{audio_id}/speakers/{label}",
    summary="Gán role cho speaker trong file",
)
def patch_speaker(
    audio_id: str,
    label: str,
    body: SpeakerRolePatchRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> dict[str, Any]:
    require_audio_access(db, current_user, audio_id)
    try:
        return service.update_speaker_role(audio_id, label, body.role)
    except SpeakerNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post(
    "/audio/{audio_id}:submit",
    response_model=SubmitAudioResponse,
    summary="Nộp file sau khi mọi đoạn đã có verdict hoặc Loại bỏ",
)
def submit_audio(
    audio_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SubmitAudioResponse:
    audio, role = require_audio_access(db, current_user, audio_id)
    allowed_seg_ids = get_assigned_segment_ids(db, current_user, audio, role)
    try:
        return service.submit_audio(
            audio_id,
            actor_id=current_user.id,
            allowed_segment_ids=allowed_seg_ids,
        )
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except SubmitBlockedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.patch(
    "/segments/{segment_id}",
    response_model=SegmentDetailResponse,
    summary="Cập nhật tags, ghi chú, biên hoặc đánh dấu discarded cho đoạn",
)
def patch_segment(
    segment_id: str,
    body: SegmentPatchRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    require_segment_access(db, current_user, segment_id)
    try:
        return service.update_segment(segment_id, body, actor_id=current_user.id)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (VersionConflictError, SegmentLockedError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.put(
    "/segments/{segment_id}/transcript",
    response_model=SegmentDetailResponse,
    summary="Lưu bản transcript người sửa (append-only, kiểm tra optimistic lock version)",
)
def save_transcript(
    segment_id: str,
    body: TranscriptSaveRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    require_segment_access(db, current_user, segment_id)
    try:
        return service.save_transcript(segment_id, body, actor_id=current_user.id)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (VersionConflictError, SegmentLockedError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.post(
    "/segments/{segment_id}/verdict",
    response_model=SegmentDetailResponse,
    summary="Chấm Đúng/Sai bản ASR kèm loại lỗi và WER thật (quy tắc nút Đúng v3)",
)
def record_verdict(
    segment_id: str,
    body: VerdictRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    require_segment_access(db, current_user, segment_id)
    try:
        return service.record_verdict(segment_id, body, actor_id=current_user.id)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (VersionConflictError, SegmentLockedError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.post(
    "/exports",
    response_model=ExportJobResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Tạo snapshot export chuẩn (Admin / Super admin)",
)
def create_export(
    body: CreateExportRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> ExportJobResponse:
    require_project_roles(db, current_user, body.project_id, ADMIN_ROLES)
    try:
        return service.create_export(body, actor_id=current_user.id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/exports",
    response_model=list[ExportJobResponse],
    summary="Danh sách snapshot export đã tạo theo project (Admin / Super admin)",
)
def list_exports(
    project_id: Annotated[str, Query()] = "proj_01",
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> list[ExportJobResponse]:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    return service.list_exports(project_id, user_id=current_user.id)


@router.get(
    "/exports/{export_id}",
    response_model=ExportJobResponse,
    summary="Xem manifest và thông tin snapshot export (Admin / Super admin)",
)
def get_export(
    export_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> ExportJobResponse:
    row = db.get(ExportJob, export_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Export not found: {export_id}",
        )
    require_project_roles(db, current_user, row.project_id, ADMIN_ROLES)
    try:
        return service.get_export(export_id, user_id=current_user.id)
    except ExportNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/exports/{export_id}/download",
    summary="Tải file ZIP snapshot export (Bearer hoặc signed download token 15p)",
)
def download_export(
    export_id: str,
    _user: User = Depends(require_export_download_access),  # noqa: B008
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> FileResponse:
    try:
        row, zip_path = service.resolve_export_zip_path(export_id)
    except ExportNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return FileResponse(
        path=str(zip_path),
        media_type="application/zip",
        filename=f"{row.project_id}_{row.format}_{row.id[:8]}.zip",
    )
