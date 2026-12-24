"""Segments, lineage, overlaps, immutable transcripts, drafts, and ASR judgements."""

from datetime import datetime
from typing import Any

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

from voice_api.db.base import Base, JsonType, StringArrayType, generate_id, utc_now


class Segment(Base):
    __tablename__ = "segments"
    __table_args__ = (
        Index("ix_segments_audio_status", "audio_id", "status"),
        Index("ix_segments_audio_priority", "audio_id", "priority"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    audio_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("audio_files.id", ondelete="CASCADE"), nullable=False
    )
    channel: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    file_speaker_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("file_speakers.id", ondelete="SET NULL"), nullable=True
    )
    vad_start_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    vad_end_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    start_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    end_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    priority: Mapped[str] = mapped_column(String(16), nullable=False, default="yellow")
    overlap: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    tags: Mapped[list[str]] = mapped_column(StringArrayType, nullable=False, default=list)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    current_transcript_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_editor_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    reviewer_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    superseded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    work_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    audio_metrics: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class SegmentLineage(Base):
    __tablename__ = "segment_lineage"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("segments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    parent_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("segments.id", ondelete="SET NULL"), nullable=True
    )
    op: Mapped[str] = mapped_column(String(16), nullable=False)  # split | merge | create
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class OverlapRegion(Base):
    __tablename__ = "overlap_regions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    audio_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("audio_files.id", ondelete="CASCADE"), nullable=False, index=True
    )
    start_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    end_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    file_speaker_ids: Mapped[list[str]] = mapped_column(
        StringArrayType, nullable=False, default=list
    )


class Transcript(Base):
    """Append-only transcript versions (never overwrite ASR/LLM rows)."""

    __tablename__ = "transcripts"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    segment_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("segments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source: Mapped[str] = mapped_column(String(32), nullable=False)  # asr|llm|human|asr_import
    text: Mapped[str] = mapped_column(Text, nullable=False)
    text_spoken: Mapped[str | None] = mapped_column(Text, nullable=True)
    words: Mapped[list[dict[str, Any]] | None] = mapped_column(JsonType, nullable=True)
    aligned_by: Mapped[str] = mapped_column(String(16), nullable=False, default="asr")
    model_version: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class TranscriptDraft(Base):
    """Overwritable autosave drafts per segment/user (v3 spec)."""

    __tablename__ = "transcript_drafts"
    __table_args__ = (UniqueConstraint("segment_id", "user_id", name="uq_draft_segment_user"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    segment_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("segments.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    text_spoken: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class AsrJudgement(Base):
    """ASR correctness judgements per segment (table name matches v3)."""

    __tablename__ = "asr_judgements"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    segment_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("segments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    verdict: Mapped[str] = mapped_column(String(16), nullable=False)  # correct | incorrect
    error_types: Mapped[list[str]] = mapped_column(StringArrayType, nullable=False, default=list)
    wer_vs_final: Mapped[float | None] = mapped_column(Float, nullable=True)
    user_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
