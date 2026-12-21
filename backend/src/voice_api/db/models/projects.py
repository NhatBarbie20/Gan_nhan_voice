"""Model registry and project configuration tables (4 separate JSONB cols per v3)."""

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from voice_api.db.base import Base, JsonType, StringArrayType, generate_id, utc_now


class ModelRegistry(Base):
    __tablename__ = "models"
    __table_args__ = (UniqueConstraint("kind", "name", "version", name="uq_model_kind_name_ver"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)  # vad|diar|asr|llm|tts
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    version: Mapped[str] = mapped_column(String(64), nullable=False)
    license: Mapped[str] = mapped_column(String(128), nullable=False, default="Internal")
    local_path: Mapped[str] = mapped_column(String(512), nullable=False, default="")
    cpu_threads: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    config: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    purposes: Mapped[list[str]] = mapped_column(StringArrayType, nullable=False, default=list)
    label_schema: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    cut_params: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    review_sampling: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    model_config: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    guideline_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
