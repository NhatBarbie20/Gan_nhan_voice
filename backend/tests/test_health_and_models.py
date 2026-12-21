"""Smoke tests for FastAPI app, 20-table v3 schema, and OpenAPI contract."""

from pathlib import Path

import yaml
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect
from voice_api.db.models import Base
from voice_api.main import app

REPO_ROOT = Path(__file__).resolve().parents[2]

EXPECTED_TABLES = {
    "users",
    "user_project_roles",
    "models",
    "projects",
    "audio_files",
    "speakers",
    "file_speakers",
    "jobs",
    "segments",
    "segment_lineage",
    "overlap_regions",
    "transcripts",
    "transcript_drafts",
    "asr_judgements",
    "tasks",
    "reviews",
    "audit_log",
    "exports",
    "tts_eval_sets",
    "tts_ratings",
}


def test_health_endpoint() -> None:
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["pipeline_mode"] == "stub"


def test_all_20_v3_tables_create_cleanly() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    inspector = inspect(engine)
    created = set(inspector.get_table_names())
    assert EXPECTED_TABLES == created


def test_openapi_yaml_contract_is_valid() -> None:
    spec_path = REPO_ROOT / "docs" / "contracts" / "openapi.yaml"
    spec = yaml.safe_load(spec_path.read_text(encoding="utf-8"))
    assert spec["openapi"] == "3.1.0"
    for required_path in (
        "/auth/login",
        "/projects",
        "/audio/{audio_id}/segments",
        "/segments/{segment_id}/draft",
        "/segments/{segment_id}/verdict",
        "/tasks/me",
        "/reviews",
        "/exports",
        "/tts/ratings",
    ):
        assert required_path in spec["paths"]
