"""Health check router."""

from fastapi import APIRouter

from voice_api.core.config import get_settings
from voice_api.db.session import get_active_db_backend

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check() -> dict[str, str]:
    settings = get_settings()
    return {
        "status": "ok",
        "service": settings.app_name,
        "version": settings.app_version,
        "pipeline_mode": settings.pipeline_mode,
        "db_backend": get_active_db_backend(),
    }
