"""SQLAlchemy engine and session helpers with zero-friction local SQLite fallback in stub mode."""

from __future__ import annotations

import logging
from collections.abc import Generator
from pathlib import Path

from sqlalchemy import create_engine, event, inspect, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from voice_api.core.config import get_settings

logger = logging.getLogger(__name__)


def _attach_sqlite_pragmas(eng: Engine) -> None:
    @event.listens_for(eng, "connect")
    def _set_pragmas(dbapi_conn, _conn_record) -> None:
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
        cursor.execute("PRAGMA busy_timeout=15000;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.close()


def _make_engine(url: str) -> Engine:
    is_sqlite = url.startswith("sqlite")
    connect_args = {"check_same_thread": False, "timeout": 15} if is_sqlite else {}
    eng = create_engine(url, pool_pre_ping=True, connect_args=connect_args, future=True)
    if is_sqlite:
        _attach_sqlite_pragmas(eng)
    return eng


_settings = get_settings()
engine: Engine = _make_engine(_settings.database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
active_db_backend: str = "postgresql" if _settings.database_url.startswith("postgres") else "sqlite"


def get_active_db_backend() -> str:
    return active_db_backend


def _ensure_dev_schema_columns(eng: Engine) -> None:
    """Safely backfill newly added columns on existing DBs (SQLite dev & PostgreSQL)."""
    inspector = inspect(eng)
    table_names = set(inspector.get_table_names())
    alter_statements: list[str] = []

    if "audio_files" in table_names:
        af_cols = {c["name"] for c in inspector.get_columns("audio_files")}
        if "folder_name" not in af_cols:
            alter_statements.append(
                "ALTER TABLE audio_files ADD COLUMN folder_name VARCHAR(255)"
            )
        if eng.dialect.name == "sqlite":
            if "language" not in af_cols:
                alter_statements.append(
                    "ALTER TABLE audio_files ADD COLUMN language VARCHAR(16) NOT NULL DEFAULT 'vi'"
                )
            if "domain" not in af_cols:
                alter_statements.append(
                    "ALTER TABLE audio_files ADD COLUMN domain VARCHAR(64)"
                    " NOT NULL DEFAULT 'general'"
                )

    if eng.dialect.name == "sqlite" and "segments" in table_names:
        seg_cols = {c["name"] for c in inspector.get_columns("segments")}
        if "audio_metrics" not in seg_cols:
            alter_statements.append(
                "ALTER TABLE segments ADD COLUMN audio_metrics JSON NOT NULL DEFAULT '{}'"
            )

    index_statements: list[str] = []
    if "audio_files" in table_names:
        index_statements.extend(
            [
                "CREATE INDEX IF NOT EXISTS ix_audio_files_status_created "
                "ON audio_files (status, created_at)",
                "CREATE INDEX IF NOT EXISTS ix_audio_files_project_folder_created "
                "ON audio_files (project_id, folder_name, created_at)",
                "CREATE INDEX IF NOT EXISTS ix_audio_files_project_created "
                "ON audio_files (project_id, created_at)",
            ]
        )
    if "jobs" in table_names:
        index_statements.append("CREATE INDEX IF NOT EXISTS ix_jobs_state ON jobs (state)")

    if alter_statements or index_statements:
        with eng.begin() as conn:
            for stmt in alter_statements:
                conn.execute(text(stmt))
            for stmt in index_statements:
                conn.execute(text(stmt))


def init_db_for_runtime() -> None:
    """Connect to PostgreSQL when available, or fall back to local SQLite in stub dev mode.

    Also ensures schema tables exist and seeds the default demo project (`proj_01`).
    """
    global engine, active_db_backend
    settings = get_settings()

    # Import models so Base.metadata knows every table
    from voice_api.core.security import hash_password
    from voice_api.db.models import Base, Project, User

    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        active_db_backend = (
            "postgresql" if settings.database_url.startswith("postgres") else "sqlite"
        )
    except Exception as exc:
        if settings.pipeline_mode != "stub":
            raise
        sqlite_path = Path(settings.dev_sqlite_path).resolve()
        sqlite_path.parent.mkdir(parents=True, exist_ok=True)
        sqlite_url = f"sqlite:///{sqlite_path.as_posix()}"
        logger.warning(
            "PostgreSQL unreachable (%s). Falling back to local dev SQLite: %s",
            exc,
            sqlite_url,
        )
        engine = _make_engine(sqlite_url)
        SessionLocal.configure(bind=engine)
        active_db_backend = "sqlite-dev"

    Base.metadata.create_all(bind=engine)
    _ensure_dev_schema_columns(engine)

    with SessionLocal() as db:
        if db.get(Project, "proj_01") is None:
            db.add(
                Project(
                    id="proj_01",
                    name="Hội thoại khám bệnh",
                    description="Project mặc định phục vụ kiểm thử Sprint 0–1.",
                    purposes=["stt", "diar"],
                    label_schema={
                        "roles": ["Bác sĩ", "Bệnh nhân", "Người nhà"],
                        "tags": [
                            "nhiễu nền",
                            "nói chồng",
                            "không nghe rõ",
                            "có nhạc",
                            "không dùng TTS",
                            "thông tin cá nhân",
                        ],
                    },
                    cut_params={
                        "min_silence_ms": 300,
                        "min_speech_s": 3,
                        "max_speech_s": 15,
                        "hard_max_s": 20,
                        "pad_ms": 150,
                        "threshold": 0.5,
                        "neg_threshold": 0.35,
                        "min_speech_ms": 250,
                        "channel_mode": "auto",
                    },
                    review_sampling={"red": 100, "yellow": 30, "green": 10, "reject_threshold": 20},
                    model_config={"diarization_enabled": True},
                )
            )
            db.commit()

        # Auto-seed initial Super Admin if the users table is completely empty.
        if db.execute(select(User.id).limit(1)).first() is None:
            admin_email = settings.initial_superadmin_email.strip().lower()
            if admin_email and settings.initial_superadmin_password:
                db.add(
                    User(
                        email=admin_email,
                        full_name=settings.initial_superadmin_name.strip() or "Super Admin",
                        password_hash=hash_password(settings.initial_superadmin_password),
                        is_super_admin=True,
                        active=True,
                        must_change_password=False,
                    )
                )
                db.commit()


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
