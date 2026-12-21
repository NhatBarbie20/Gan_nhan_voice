"""SQLAlchemy declarative base and portable PostgreSQL column types."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import JSON, String
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase


def generate_id() -> str:
    return str(uuid4())


def utc_now() -> datetime:
    return datetime.now(UTC)


# Native JSONB / ARRAY on PostgreSQL; standard JSON on SQLite for fast Sprint 0 unit tests.
JsonType = JSON().with_variant(JSONB(), "postgresql")
StringArrayType = JSON().with_variant(ARRAY(String()), "postgresql")


class Base(DeclarativeBase):
    """Base ORM class for all VoiceLabel Studio tables."""
