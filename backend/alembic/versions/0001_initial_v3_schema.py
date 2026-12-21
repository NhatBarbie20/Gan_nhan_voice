"""Initial v3 schema (20 tables: v1.0 core + v1.1 speakers/TTS).

Revision ID: 0001_initial_v3_schema
Revises:
Create Date: 2026-12-21
"""

from collections.abc import Sequence

from alembic import op
from voice_api.db.models import Base

revision: str = "0001_initial_v3_schema"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
