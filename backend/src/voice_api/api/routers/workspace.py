"""Real workspace REST router: stats, media stream, labeling, project update, models & audit."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from voice_api.core.config import Settings, get_settings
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
    SegmentNotFoundError,
    SegmentPatchRequest,
    SpeakerNotFoundError,
    SpeakerRolePatchRequest,
    SubmitAudioResponse,
    SubmitBlockedError,
    TranscriptSaveRequest,
    UserSummary,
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
    summary="Thống kê thật của project (file, đoạn VAD, độ phủ/độ chính xác ASR, lỗi)",
)
def project_stats(
    project_id: str,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> ProjectStatsResponse:
    try:
        return service.get_project_stats(project_id)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.patch(
    "/projects/{project_id}",
    summary="Cập nhật cấu hình project (label_schema, cut_params, review_sampling, model_config)",
)
def update_project(
    project_id: str,
    body: ProjectUpdateRequest,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> dict[str, Any]:
    try:
        return service.update_project(project_id, body)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/projects/{project_id}/audit-logs",
    response_model=list[AuditLogEntry],
    summary="Audit log thật theo project",
)
def project_audit_logs(
    project_id: str,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> list[AuditLogEntry]:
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
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> list[ModelRuntimeStatus]:
    return service.list_runtime_models()


@router.get(
    "/users",
    response_model=list[UserSummary],
    summary="Danh sách tài khoản từ DB",
)
def list_users(
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> list[UserSummary]:
    return service.list_users()


@router.get(
    "/audio/{audio_id}",
    response_model=AudioFileDetailResponse,
    summary="Chi tiết một file audio/video",
)
def get_audio_detail(
    audio_id: str,
    db: Annotated[Session, Depends(get_db)],
    storage: Annotated[MinioStorageService, Depends(get_storage_service)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AudioFileDetailResponse:
    service = IngestService(db=db, storage=storage, settings=settings)
    try:
        return service.get_audio_detail(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/media",
    response_model=AudioMediaResponse,
    summary="Lấy URL phát audio + peaks (MinIO presigned 15 phút hoặc local stream)",
)
def get_audio_media(
    audio_id: str,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> AudioMediaResponse:
    try:
        return service.get_audio_media_info(audio_id)
    except AudioNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/audio/{audio_id}/stream",
    summary="Stream file WAV chuẩn hóa từ local storage (hỗ trợ HTTP Range)",
)
def stream_audio(
    audio_id: str,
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
    summary="Lấy dữ liệu peaks.json cho waveform",
)
def get_audio_peaks(
    audio_id: str,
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
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> dict[str, Any]:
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
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SubmitAudioResponse:
    try:
        return service.submit_audio(audio_id)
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
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    try:
        return service.update_segment(segment_id, body)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except VersionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.put(
    "/segments/{segment_id}/transcript",
    response_model=SegmentDetailResponse,
    summary="Lưu bản transcript người sửa (append-only, kiểm tra optimistic lock version)",
)
def save_transcript(
    segment_id: str,
    body: TranscriptSaveRequest,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    try:
        return service.save_transcript(segment_id, body)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except VersionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.post(
    "/segments/{segment_id}/verdict",
    response_model=SegmentDetailResponse,
    summary="Chấm Đúng/Sai bản ASR kèm loại lỗi và WER thật (quy tắc nút Đúng v3)",
)
def record_verdict(
    segment_id: str,
    body: VerdictRequest,
    service: WorkspaceService = Depends(get_workspace_service),  # noqa: B008
) -> SegmentDetailResponse:
    try:
        return service.record_verdict(segment_id, body)
    except SegmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except VersionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.post(
    "/exports",
    response_model=ExportJobResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Tạo snapshot export đa tác vụ (stt/tts/rttm/asr_eval/llm_correction)",
)
def create_export(
    body: CreateExportRequest,
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> ExportJobResponse:
    try:
        return service.create_export(body)
    except ProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/exports",
    response_model=list[ExportJobResponse],
    summary="Danh sách snapshot export đã tạo theo project",
)
def list_exports(
    project_id: Annotated[str, Query()] = "proj_01",
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> list[ExportJobResponse]:
    return service.list_exports(project_id)


@router.get(
    "/exports/{export_id}",
    response_model=ExportJobResponse,
    summary="Xem manifest và thông tin snapshot export",
)
def get_export(
    export_id: str,
    service: ExportService = Depends(get_export_service),  # noqa: B008
) -> ExportJobResponse:
    try:
        return service.get_export(export_id)
    except ExportNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/exports/{export_id}/download",
    summary="Tải file ZIP snapshot export",
)
def download_export(
    export_id: str,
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
