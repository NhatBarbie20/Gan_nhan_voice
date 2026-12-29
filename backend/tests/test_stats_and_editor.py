"""Integration tests for real project statistics, media streaming, labeling, and admin APIs."""

from __future__ import annotations

import io
import math
import struct
import wave
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from voice_api.core.config import Settings, get_settings
from voice_api.core.security import create_access_token, hash_password
from voice_api.db import session as db_session
from voice_api.db.models import AsrJudgement, Base, Project, Transcript, User
from voice_api.db.session import get_db
from voice_api.main import create_app
from voice_api.services import pipeline_runner
from voice_api.services.storage import get_storage_service


class _FakeStorage:
    def is_reachable(self, ttl_s: float = 30.0) -> bool:
        return False

    def upload_file(self, local_path: str | Path, bucket: str, key: str) -> str:
        raise ConnectionError("MinIO offline in unit test")

    def delete_prefix(self, bucket: str, prefix: str) -> int:
        return 0


class _FakeVadAdapter:
    model_path = Path("fake_silero.onnx")

    def run_on_wav(self, wav_path: str | Path, params: Any = None) -> list[dict[str, int]]:
        return [{"vad_start_ms": 0, "vad_end_ms": 100, "start_ms": 0, "end_ms": 120}]


class _FakeAsrAdapter:
    def transcribe_batch(self, slices: list[tuple[str, bytes]]) -> list[dict[str, Any]]:
        return [
            {
                "text": "BỆNH NHÂN ĐAU ĐẦU",
                "duration": 0.12,
                "model_version": "thinklabs-stt-v1/test",
            }
            for _ in slices
        ]


def _make_wav(duration_s: float = 0.12, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n_frames = int(duration_s * sample_rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_frames):
            val = int(12000 * math.sin(2 * math.pi * 440 * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def _setup_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    testing_session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    with testing_session() as db:
        db.add(
            Project(
                id="proj_01",
                name="Stats Test Project",
                purposes=["stt"],
                review_sampling={"red": 0, "yellow": 0, "green": 0, "reject_threshold": 20},
            )
        )
        db.add(
            User(
                id="usr_sa",
                email="sa@test.local",
                full_name="Test SA",
                password_hash=hash_password("Pass123!"),
                is_super_admin=True,
                active=True,
                must_change_password=False,
            )
        )
        db.commit()

    monkeypatch.setattr(db_session, "SessionLocal", testing_session)

    def _sync_submit(audio_id: str, start_from_step: str = "normalize", **kwargs: Any) -> None:
        return pipeline_runner.run_audio_pipeline_background(
            audio_id,
            start_from_step,
            session_factory=testing_session,
            settings=kwargs.get("settings"),
            storage=kwargs.get("storage"),
            vad_adapter=_FakeVadAdapter(),
            asr_adapter=_FakeAsrAdapter(),
        )

    monkeypatch.setattr("voice_api.api.routers.ingest.submit_pipeline_job", _sync_submit)
    monkeypatch.setattr("voice_api.main.init_db_for_runtime", lambda: None)

    storage_dir = tmp_path / "storage"
    storage_dir.mkdir(parents=True, exist_ok=True)
    test_settings = Settings(
        minio_internal_endpoint="http://127.0.0.1:59999",
        minio_public_endpoint="https://media.example.local",
        local_storage_root=str(storage_dir),
        dropzone_root=str(tmp_path / "dropzone"),
        pipeline_mode="stub",
        voice_api_key="super-secret-never-leak",
    )

    app = create_app()

    def _override_db():
        with testing_session() as db:
            yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_storage_service] = lambda: _FakeStorage()
    token = create_access_token("usr_sa", True, test_settings)
    return TestClient(app, headers={"Authorization": f"Bearer {token}"}), testing_session


def test_project_stats_empty_and_after_real_upload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf = _setup_app(tmp_path, monkeypatch)

    empty = client.get("/api/v1/projects/proj_01/stats")
    assert empty.status_code == 200
    body = empty.json()
    assert body["files"]["total"] == 0
    assert body["segments"]["total"] == 0
    assert body["asr_eval"]["judged_count"] == 0

    upload = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("sample.wav", _make_wav(), "audio/wav")},
    )
    assert upload.status_code == 201

    stats = client.get("/api/v1/projects/proj_01/stats").json()
    assert stats["files"]["total"] == 1
    assert stats["files"]["audio_count"] == 1
    assert stats["segments"]["total"] == 1
    assert stats["segments"]["with_asr_text"] == 1
    assert stats["speakers_count"] == 1
    pipe = {s["step"]: s for s in stats["pipeline"]}
    assert pipe["normalize"]["succeeded"] == 1
    assert pipe["vad"]["succeeded"] == 1
    assert pipe["asr"]["succeeded"] == 1
    assert pipe["classify"]["succeeded"] == 1
    assert pipe["diarization"]["not_ready"] == 1
    assert pipe["llm"]["not_ready"] == 1


def test_audio_media_stream_and_peaks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf = _setup_app(tmp_path, monkeypatch)
    audio_id = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("listen.wav", _make_wav(), "audio/wav")},
    ).json()["id"]

    media = client.get(f"/api/v1/audio/{audio_id}/media")
    assert media.status_code == 200
    assert media.json()["audio_url"].startswith(f"/api/v1/audio/{audio_id}/stream?token=")
    assert media.json()["peaks_url"].startswith(f"/api/v1/audio/{audio_id}/peaks?token=")

    stream = client.get(f"/api/v1/audio/{audio_id}/stream")
    assert stream.status_code == 200
    assert stream.headers["content-type"].startswith("audio/wav")
    assert stream.content.startswith(b"RIFF")

    peaks = client.get(f"/api/v1/audio/{audio_id}/peaks")
    assert peaks.status_code == 200
    assert len(peaks.json()["peaks"]) > 0


def test_segment_verdict_updates_stats_and_enforces_optimistic_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, session_factory = _setup_app(tmp_path, monkeypatch)
    audio_id = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("judge.wav", _make_wav(), "audio/wav")},
    ).json()["id"]

    seg = client.get(f"/api/v1/audio/{audio_id}/segments").json()[0]
    seg_id = seg["id"]
    orig_version = seg["version"]

    # Record incorrect verdict with edited text
    verdict_res = client.post(
        f"/api/v1/segments/{seg_id}/verdict",
        json={
            "verdict": "incorrect",
            "error_types": ["sai_tu"],
            "text": "bệnh nhân đau bụng",
            "version": orig_version,
        },
    )
    assert verdict_res.status_code == 200
    updated = verdict_res.json()
    assert updated["verdict"] == "incorrect"
    assert updated["error_types"] == ["sai_tu"]
    assert updated["current_text"] == "bệnh nhân đau bụng"
    assert updated["asr_text"] == "BỆNH NHÂN ĐAU ĐẦU"  # immutable ASR preserved
    assert updated["version"] == orig_version + 1

    # Stale version -> 409
    stale = client.post(
        f"/api/v1/segments/{seg_id}/verdict",
        json={"verdict": "correct", "version": orig_version},
    )
    assert stale.status_code == 409

    with session_factory() as db:
        trs = db.execute(select(Transcript).where(Transcript.segment_id == seg_id)).scalars().all()
        assert {t.source for t in trs} == {"asr", "human"}
        judgement = db.execute(
            select(AsrJudgement).where(AsrJudgement.segment_id == seg_id)
        ).scalar_one()
        assert judgement.wer_vs_final is not None and judgement.wer_vs_final > 0

    stats = client.get("/api/v1/projects/proj_01/stats").json()
    assert stats["asr_eval"]["judged_count"] == 1
    assert stats["asr_eval"]["incorrect_count"] == 1
    assert stats["asr_eval"]["accuracy_pct"] == 0.0
    assert stats["asr_eval"]["error_breakdown"][0]["error_type"] == "sai_tu"

    # Update speaker role
    sp_res = client.patch(f"/api/v1/audio/{audio_id}/speakers/SPK_1", json={"role": "Bác sĩ"})
    assert sp_res.status_code == 200
    assert client.get(f"/api/v1/audio/{audio_id}/segments").json()[0]["role"] == "Bác sĩ"

    # Submit audio
    sub_res = client.post(f"/api/v1/audio/{audio_id}:submit")
    assert sub_res.status_code == 200
    assert sub_res.json()["status"] == "done"
    assert sub_res.json()["accepted_segments"] == 1


def test_project_patch_runtime_models_and_audit_logs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf = _setup_app(tmp_path, monkeypatch)

    patch_res = client.patch(
        "/api/v1/projects/proj_01",
        json={"cut_params": {"min_silence_ms": 450, "min_speech_s": 2, "max_speech_s": 12}},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["cut_params"]["min_silence_ms"] == 450

    models_res = client.get("/api/v1/models")
    assert models_res.status_code == 200
    models = models_res.json()
    assert len(models) == 5
    # Secret API key must never leak in /models response
    assert "super-secret-never-leak" not in models_res.text

    audit_res = client.get("/api/v1/projects/proj_01/audit-logs")
    assert audit_res.status_code == 200
    actions = [entry["action"] for entry in audit_res.json()]
    assert "update" in actions
