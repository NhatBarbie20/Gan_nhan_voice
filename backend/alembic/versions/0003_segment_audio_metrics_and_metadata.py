"""Add audio_files.language/domain and segments.audio_metrics for multi-task ML scaling.

Revision ID: 0003_segment_audio_metrics
Revises: 0002_media_ingest_and_dedup
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_segment_audio_metrics"
down_revision: str | None = "0002_media_ingest_and_dedup"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "audio_files",
        sa.Column("language", sa.String(length=16), nullable=False, server_default="vi"),
    )
    op.add_column(
        "audio_files",
        sa.Column("domain", sa.String(length=64), nullable=False, server_default="general"),
    )
    json_type = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
    op.add_column(
        "segments",
        sa.Column("audio_metrics", json_type, nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("segments", "audio_metrics")
    op.drop_column("audio_files", "domain")
    op.drop_column("audio_files", "language")
