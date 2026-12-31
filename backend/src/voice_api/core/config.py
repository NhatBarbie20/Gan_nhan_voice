"""Application settings loaded from environment variables."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "VoiceLabel Studio API"
    app_version: str = "0.1.0"
    api_prefix: str = "/api/v1"

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/voicelabel"
    redis_url: str = "redis://localhost:6379/0"

    # Separate internal (container-to-MinIO) and public (browser SigV4 presigned URLs) endpoints.
    minio_internal_endpoint: str = "http://localhost:9000"
    minio_public_endpoint: str = "http://localhost:9000"
    minio_region: str = "us-east-1"
    minio_access_key: str = "minioadmin"
    minio_secret_key: str = "minioadmin"
    minio_bucket_incoming: str = "incoming"
    minio_bucket_audio: str = "audio"
    minio_bucket_exports: str = "exports"
    presigned_url_ttl_seconds: int = 900

    # MinIO webhook shared secret for POST /api/v1/webhooks/minio
    minio_webhook_token: str = "change-me-webhook-token"

    # Server drop-zone directory (read-only mount recommended in Docker)
    dropzone_enabled: bool = True
    dropzone_root: str = "./data/incoming"

    # Local dev fallbacks (used only when PIPELINE_MODE=stub and Postgres/MinIO are offline)
    local_storage_root: str = "./data/storage"
    dev_sqlite_path: str = "./data/voicelabel_dev.db"

    # Real Silero VAD (CPU ONNX) & Thinklabs STT v1 API
    silero_vad_model_path: str = "./models/vad/silero_vad.onnx"
    voice_api_base_url: str = "https://rhel-ai.ih1.thinklabs.com.vn/voice"
    voice_api_key: str = ""
    voice_stt_batch_size: int = 32
    voice_stt_timeout_seconds: float = 60.0

    jwt_secret_key: str = "change-me-in-production"
    jwt_access_ttl_minutes: int = 30
    jwt_refresh_ttl_days: int = 7

    initial_superadmin_email: str = "admin@voicelabel.local"
    initial_superadmin_password: str = "Admin@123456"
    initial_superadmin_name: str = "Super Admin"

    pipeline_mode: str = "stub"
    pipeline_workers: int = 2
    pipeline_dispatcher_poll_seconds: float = 2.0
    models_config_path: str = "configs/models.example.yaml"
    sentry_dsn: str = ""
    cors_origins: str = "http://localhost:5173"

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
