"""Add media ingest metadata and deduplication indexes on audio_files.

Revision ID: 0002_media_ingest_and_dedup
Revises: 0001_initial_v3_schema
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002_media_ingest_and_dedup"
down_revision: str | None = "0001_initial_v3_schema"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("audio_files", sa.Column("source_key", sa.String(length=512), nullable=True))
    op.add_column("audio_files", sa.Column("content_hash", sa.String(length=64), nullable=True))
    op.add_column(
        "audio_files",
        sa.Column("media_kind", sa.String(length=16), nullable=False, server_default="audio"),
    )
    op.add_column("audio_files", sa.Column("original_ext", sa.String(length=16), nullable=True))
    op.create_index(
        "ix_audio_files_project_hash", "audio_files", ["project_id", "content_hash"], unique=False
    )
    op.create_index(
        "ix_audio_files_project_source_key",
        "audio_files",
        ["project_id", "source_key"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_audio_files_project_source_key", table_name="audio_files")
    op.drop_index("ix_audio_files_project_hash", table_name="audio_files")
    op.drop_column("audio_files", "original_ext")
    op.drop_column("audio_files", "media_kind")
    op.drop_column("audio_files", "content_hash")
    op.drop_column("audio_files", "source_key")
