"""TTS evaluation tables (activated in v1.1 per v3)."""

from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from voice_api.db.base import Base, JsonType, generate_id, utc_now


class TtsEvalSet(Base):
    __tablename__ = "tts_eval_sets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    project_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    sentences: Mapped[list[dict[str, Any]]] = mapped_column(JsonType, nullable=False, default=list)
    created_by: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class TtsRating(Base):
    __tablename__ = "tts_ratings"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=generate_id)
    eval_set_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("tts_eval_sets.id", ondelete="CASCADE"), nullable=False
    )
    item_id: Mapped[str] = mapped_column(String(64), nullable=False)
    model_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("models.id", ondelete="SET NULL"), nullable=True
    )
    rater_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    mos: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..5
    ab_choice: Mapped[str | None] = mapped_column(String(16), nullable=True)  # A | B | tie
    error_words: Mapped[list[dict[str, Any]]] = mapped_column(
        JsonType, nullable=False, default=list
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
