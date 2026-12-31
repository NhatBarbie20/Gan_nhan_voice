"""Audio files, global/local speakers, and pipeline job tracking."""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from voice_api.db.base import Base, JsonType, generate_id, utc_now


class AudioFile(Base):
    __tablename__ = "audio_files"
    __table_args__ = (
        Index("ix_audio_files_project_hash", "project_id", "content_hash"),
        Index("ix_audio_files_project_source_key", "project_id", "source_key"),
        Index("ix_audio_files_status_created", "status", "created_at"),
        Index("ix_audio_files_project_folder_created", "project_id", "folder_name", "created_at"),
        Index("ix_audio_files_project_created", "project_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    project_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    folder_name: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    uri_original: Mapped[str] = mapped_column(String(512), nullable=False)
    uri_16k: Mapped[list[str]] = mapped_column(JsonType, nullable=False, default=list)
    uri_peaks: Mapped[str | None] = mapped_column(String(512), nullable=True)
    duration_s: Mapped[float | None] = mapped_column(Float, nullable=True)
    sample_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    channels: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    codec: Mapped[str | None] = mapped_column(String(64), nullable=True)
    snr_db: Mapped[float | None] = mapped_column(Float, nullable=True)
    source: Mapped[str] = mapped_column(String(64), nullable=False, default="upload")
    source_key: Mapped[str | None] = mapped_column(String(512), nullable=True)
    content_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    media_kind: Mapped[str] = mapped_column(String(16), nullable=False, default="audio")
    original_ext: Mapped[str | None] = mapped_column(String(16), nullable=True)
    language: Mapped[str] = mapped_column(String(16), nullable=False, default="vi")
    domain: Mapped[str] = mapped_column(String(64), nullable=False, default="general")
    recorded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consent_ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    synthetic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    assignee_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class Speaker(Base):
    """Global speaker identity table (activated in v1.1 TTS & speaker linking)."""

    __tablename__ = "speakers"
    __table_args__ = (UniqueConstraint("project_id", "code", name="uq_speaker_project_code"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    project_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    role: Mapped[str | None] = mapped_column(String(64), nullable=True)
    gender: Mapped[str | None] = mapped_column(String(32), nullable=True)
    age_group: Mapped[str | None] = mapped_column(String(32), nullable=True)
    dialect: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class FileSpeaker(Base):
    __tablename__ = "file_speakers"
    __table_args__ = (UniqueConstraint("audio_id", "local_label", name="uq_file_speaker_label"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    audio_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("audio_files.id", ondelete="CASCADE"), nullable=False
    )
    local_label: Mapped[str] = mapped_column(String(64), nullable=False)
    speaker_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("speakers.id", ondelete="SET NULL"), nullable=True
    )
    role: Mapped[str | None] = mapped_column(String(64), nullable=True)


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        Index("ix_jobs_audio_step", "audio_id", "step"),
        Index("ix_jobs_state", "state"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    audio_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("audio_files.id", ondelete="CASCADE"), nullable=False
    )
    step: Mapped[str] = mapped_column(String(32), nullable=False)
    state: Mapped[str] = mapped_column(String(32), nullable=False, default="queued")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
