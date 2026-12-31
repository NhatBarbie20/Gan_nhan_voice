"""FastAPI application factory for VoiceLabel Studio."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from voice_api.api.routers.auth import router as auth_router
from voice_api.api.routers.health import router as health_router
from voice_api.api.routers.ingest import router as ingest_router
from voice_api.api.routers.reviews import router as reviews_router
from voice_api.api.routers.stubs import (
    audio_router,
    models_router,
    segments_router,
    tasks_router,
    tts_router,
)
from voice_api.api.routers.workspace import router as workspace_router
from voice_api.core.config import get_settings
from voice_api.db.session import init_db_for_runtime
from voice_api.services.pipeline_runner import (
    recover_stale_pipeline_jobs,
    start_pipeline_dispatcher,
    stop_pipeline_dispatcher,
)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db_for_runtime()
    recover_stale_pipeline_jobs()
    start_pipeline_dispatcher()
    try:
        yield
    finally:
        stop_pipeline_dispatcher()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="On-premise STT, Diarization, and TTS speech annotation API (v3 contract).",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(health_router)
    for router in (
        auth_router,
        ingest_router,
        workspace_router,
        models_router,
        audio_router,
        segments_router,
        tasks_router,
        reviews_router,
        tts_router,
    ):
        app.include_router(router, prefix=settings.api_prefix)

    return app


app = create_app()
