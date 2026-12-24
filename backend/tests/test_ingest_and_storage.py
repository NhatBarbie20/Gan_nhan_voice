"""Unit tests for fast-fail MinIO, real upload, Silero VAD, Thinklabs ASR, not_ready & rerun."""

from __future__ import annotations

import io
import math
import struct
import time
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
from voice_api.db.models import AudioFile, AuditLog, Base, Job, Project, Segment, Transcript, User
from voice_api.db.session import get_db
from voice_api.main import create_app
from voice_api.services import pipeline_runner
from voice_api.services.storage import MinioStorageService, get_storage_service


class _FakeStorage:
    def __init__(self, objects: list[dict[str, Any]] | None = None) -> None:
        self._objects = objects or []

    def list_objects(self, bucket: str, prefix: str = "") -> list[dict[str, Any]]:
        return [o for o in self._objects if str(o.get("key", "")).startswith(prefix)]

    def upload_file(self, local_path: str | Path, bucket: str, key: str) -> str:
        raise ConnectionError("MinIO offline in unit test — fast fail to local://")

    def delete_prefix(self, bucket: str, prefix: str) -> int:
        return 0


class _FakeVadAdapter:
    model_path = Path("fake_silero.onnx")

    def run_on_wav(self, wav_path: str | Path, params: Any = None) -> list[dict[str, int]]:
        return [
            {"vad_start_ms": 0, "vad_end_ms": 80, "start_ms": 0, "end_ms": 100},
        ]


class _FakeAsrAdapter:
    def transcribe_batch(self, slices: list[tuple[str, bytes]]) -> list[dict[str, Any]]:
        return [
            {
                "text": "CHÀO ANH MỜI ANH NGỒI",
                "duration": 0.1,
                "model_version": "thinklabs-stt-v1/test",
            }
            for _ in slices
        ]


def _make_real_wav_bytes(duration_s: float = 0.24, sample_rate: int = 16000) -> bytes:
    """Create a PCM16 WAV with quiet background and active tone burst (SNR > 15 dB)."""
    buf = io.BytesIO()
    n_frames = int(duration_s * sample_rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_frames):
            t = i / sample_rate
            amp = 12000 if (duration_s * 0.2) <= t <= (duration_s * 0.8) else 80
            val = int(amp * math.sin(2 * math.pi * 440 * t))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def _setup_app(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    fake_objects: list[dict[str, Any]] | None = None,
    *,
    use_fake_asr: bool = True,
):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    testing_session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    with testing_session() as db:
        db.add(Project(id="proj_01", name="Test Project", purposes=["stt"]))
        sa = User(
            id="usr_sa",
            email="sa@test.local",
            full_name="Test SA",
            password_hash=hash_password("Pass123!"),
            is_super_admin=True,
            active=True,
            must_change_password=False,
        )
        db.add(sa)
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
            asr_adapter=_FakeAsrAdapter() if use_fake_asr else None,
        )

    monkeypatch.setattr("voice_api.api.routers.ingest.submit_pipeline_job", _sync_submit)
    monkeypatch.setattr("voice_api.main.init_db_for_runtime", lambda: None)

    dropzone_dir = tmp_path / "dropzone"
    dropzone_dir.mkdir(parents=True, exist_ok=True)
    storage_dir = tmp_path / "storage"
    storage_dir.mkdir(parents=True, exist_ok=True)

    test_settings = Settings(
        minio_internal_endpoint="http://127.0.0.1:59999",
        minio_public_endpoint="https://media.example.local",
        minio_bucket_incoming="incoming",
        minio_webhook_token="secret-webhook-123",
        dropzone_root=str(dropzone_dir),
        local_storage_root=str(storage_dir),
        dropzone_enabled=True,
        pipeline_mode="stub",
        voice_api_key="",
    )
    app = create_app()

    def _override_db():
        with testing_session() as db:
            yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_storage_service] = lambda: _FakeStorage(fake_objects)
    token = create_access_token("usr_sa", True, test_settings)
    client = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    return client, testing_session, dropzone_dir


def test_offline_minio_fast_fails_under_one_second() -> None:
    settings = Settings(minio_internal_endpoint="http://127.0.0.1:59998")
    svc = MinioStorageService(settings)
    t0 = time.perf_counter()
    with pytest.raises(ConnectionError):
        svc.upload_file("nonexistent.wav", "audio", "k.wav")
    assert (time.perf_counter() - t0) < 1.0


def test_presigned_url_uses_public_endpoint_not_internal() -> None:
    settings = Settings(
        minio_internal_endpoint="http://minio:9000",
        minio_public_endpoint="https://media.internal.local:9443",
        minio_access_key="minioadmin",
        minio_secret_key="minioadmin",
        presigned_url_ttl_seconds=900,
    )
    svc = MinioStorageService(settings)
    url = svc.generate_presigned_get("audio", "proj_01/aud_0042/16k.wav")
    assert url.startswith("https://media.internal.local:9443/audio/proj_01/aud_0042/16k.wav?")
    assert "minio:9000" not in url
    assert "X-Amz-Expires=900" in url


def test_real_upload_runs_vad_asr_and_marks_unimplemented_not_ready(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf, _dz = _setup_app(tmp_path, monkeypatch, use_fake_asr=True)
    wav_bytes = _make_real_wav_bytes()

    resp = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("test_sample.wav", wav_bytes, "audio/wav")},
        data={"consent_ok": "true"},
    )
    assert resp.status_code == 201
    audio_id = resp.json()["id"]

    listing = client.get("/api/v1/projects/proj_01/audio")
    assert listing.status_code == 200
    item = listing.json()[0]
    assert item["status"] == "todo"
    assert item["segment_count"] == 1

    states = {j["step"]: j["state"] for j in item["jobs"]}
    assert states["normalize"] == "succeeded"
    assert states["vad"] == "succeeded"
    assert states["diarization"] == "not_ready"
    assert states["asr"] == "succeeded"
    assert states["llm"] == "not_ready"
    assert states["classify"] == "succeeded"

    segs = client.get(f"/api/v1/audio/{audio_id}/segments")
    assert segs.status_code == 200
    seg_rows = segs.json()
    assert len(seg_rows) == 1
    assert seg_rows[0]["speaker_local"] == "SPK_1"
    assert seg_rows[0]["asr_text"] == "CHÀO ANH MỜI ANH NGỒI"
    assert seg_rows[0]["priority"] == "yellow"

    # Duplicate upload -> 409
    dup = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("test_sample.wav", wav_bytes, "audio/wav")},
    )
    assert dup.status_code == 409


def test_asr_marked_not_ready_when_api_key_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf, _dz = _setup_app(tmp_path, monkeypatch, use_fake_asr=False)
    resp = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("nokey.wav", _make_real_wav_bytes(), "audio/wav")},
    )
    assert resp.status_code == 201
    item = client.get("/api/v1/projects/proj_01/audio").json()[0]
    states = {j["step"]: j["state"] for j in item["jobs"]}
    assert states["asr"] == "not_ready"
    assert states["llm"] == "not_ready"
    assert states["diarization"] == "not_ready"


def test_vad_rerun_guard_returns_409_after_human_edit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, session_factory, _dz = _setup_app(tmp_path, monkeypatch)
    created = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("guard.wav", _make_real_wav_bytes(), "audio/wav")},
    ).json()
    audio_id = created["id"]

    ok_rerun = client.post(f"/api/v1/audio/{audio_id}/pipeline:rerun?step=vad")
    assert ok_rerun.status_code == 200

    with session_factory() as db:
        seg = Segment(
            id="seg_guard_1",
            audio_id=audio_id,
            channel=0,
            vad_start_ms=0,
            vad_end_ms=100,
            start_ms=0,
            end_ms=100,
            status="editing",
            priority="yellow",
        )
        db.add(seg)
        db.flush()
        db.add(Transcript(segment_id=seg.id, source="human", text="đã sửa tay"))
        db.commit()

    assert client.post(f"/api/v1/audio/{audio_id}/pipeline:rerun?step=vad").status_code == 409


def test_dropzone_sync_preview_dedup_and_path_traversal_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, session_factory, dropzone_dir = _setup_app(tmp_path, monkeypatch)
    proj_dir = dropzone_dir / "proj_01"
    proj_dir.mkdir(parents=True)
    (proj_dir / "a.wav").write_bytes(_make_real_wav_bytes(0.08))
    (proj_dir / "b.wav").write_bytes(_make_real_wav_bytes(0.10))
    (proj_dir / "ignore.txt").write_bytes(b"plain text")
    (proj_dir / "partial.wav.part").write_bytes(b"incomplete")
    (proj_dir / "empty.mp3").write_bytes(b"")

    assert (
        client.post("/api/v1/projects/proj_01/ingest/dropzone:sync", json={"subdir": "../etc"})
        .status_code
        == 400
    )

    dry = client.post("/api/v1/projects/proj_01/ingest/dropzone:sync", json={"dry_run": True})
    assert dry.status_code == 200
    assert dry.json()["queued"] == 2
    assert dry.json()["skipped_unsupported"] == 3

    r1 = client.post("/api/v1/projects/proj_01/ingest/dropzone:sync", json={})
    assert r1.status_code == 200
    assert r1.json()["queued"] == 2

    with session_factory() as db:
        assert len(db.execute(select(AudioFile)).scalars().all()) == 2
        assert len(db.execute(select(Job)).scalars().all()) == 12

    r2 = client.post("/api/v1/projects/proj_01/ingest/dropzone:sync", json={})
    assert r2.status_code == 200
    assert r2.json()["queued"] == 0
    assert r2.json()["skipped_duplicate"] == 2


def test_minio_sync_lists_and_deduplicates(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    objects = [
        {"key": "proj_01/batch1/video_01.mp4", "size": 2048, "etag": "etag1"},
        {"key": "proj_01/batch1/audio_01.flac", "size": 1024, "etag": "etag2"},
        {"key": "proj_01/batch1/photo.jpg", "size": 512, "etag": "etag3"},
        {"key": "proj_02/other.mp3", "size": 1024, "etag": "etag4"},
    ]
    client, _sf, _dz = _setup_app(tmp_path, monkeypatch, fake_objects=objects)

    r1 = client.post("/api/v1/projects/proj_01/ingest/minio:sync", json={})
    assert r1.status_code == 200
    assert r1.json()["queued"] == 2
    assert r1.json()["skipped_unsupported"] == 1

    r2 = client.post("/api/v1/projects/proj_01/ingest/minio:sync", json={})
    assert r2.status_code == 200
    assert r2.json()["queued"] == 0
    assert r2.json()["skipped_duplicate"] == 2


def test_minio_webhook_auth_and_idempotency(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, session_factory, _dz = _setup_app(tmp_path, monkeypatch)
    event = {
        "Records": [
            {
                "s3": {
                    "bucket": {"name": "incoming"},
                    "object": {
                        "key": "proj_01/ca+kh%C3%A1m+01.mp4",
                        "size": 99999,
                        "eTag": "abc123etag",
                    },
                }
            }
        ]
    }

    assert client.post("/api/v1/webhooks/minio", json=event).status_code == 401
    assert (
        client.post(
            "/api/v1/webhooks/minio",
            json=event,
            headers={"Authorization": "Bearer wrong-token"},
        ).status_code
        == 401
    )

    headers = {"Authorization": "Bearer secret-webhook-123"}
    r1 = client.post("/api/v1/webhooks/minio", json=event, headers=headers)
    assert r1.status_code == 200
    assert r1.json()["queued"] == 1

    with session_factory() as db:
        row = db.execute(select(AudioFile)).scalar_one()
        assert row.name == "ca khám 01.mp4"
        assert row.source == "minio_webhook"
        assert row.media_kind == "video"

    r2 = client.post("/api/v1/webhooks/minio", json=event, headers=headers)
    assert r2.status_code == 200
    assert r2.json()["queued"] == 0
    assert r2.json()["skipped_duplicate"] == 1


def test_delete_single_audio_cleans_db_artifacts_logs_audit_and_preserves_dropzone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, session_factory, dropzone_dir = _setup_app(tmp_path, monkeypatch)
    proj_dir = dropzone_dir / "proj_01"
    proj_dir.mkdir(parents=True, exist_ok=True)
    dz_file = proj_dir / "keep_me.wav"
    dz_file.write_bytes(_make_real_wav_bytes(0.12))

    sync_res = client.post("/api/v1/projects/proj_01/ingest/dropzone:sync", json={})
    assert sync_res.status_code == 200
    audio_id = sync_res.json()["audio_ids"][0]

    artifact_dir = tmp_path / "storage" / "audio" / "proj_01" / audio_id
    artifact_dir.mkdir(parents=True, exist_ok=True)
    (artifact_dir / "16k.wav").write_bytes(b"wavdata")

    assert client.delete("/api/v1/audio/nonexistent_id").status_code == 404

    del_res = client.delete(f"/api/v1/audio/{audio_id}")
    assert del_res.status_code == 200
    assert del_res.json() == {"deleted": True, "id": audio_id, "name": "keep_me.wav"}

    with session_factory() as db:
        assert db.get(AudioFile, audio_id) is None
        assert db.execute(select(Job).where(Job.audio_id == audio_id)).scalars().all() == []
        assert db.execute(select(Segment).where(Segment.audio_id == audio_id)).scalars().all() == []
        assert db.execute(select(Transcript)).scalars().all() == []
        audit = db.execute(
            select(AuditLog).where(
                AuditLog.entity == "audio_file",
                AuditLog.entity_id == audio_id,
                AuditLog.action == "delete",
            )
        ).scalar_one()
        assert audit.before == {
            "name": "keep_me.wav",
            "source": "dropzone",
            "media_kind": "audio",
        }

    assert not artifact_dir.exists()
    assert dz_file.exists()

    # Re-uploading the same content now succeeds (201, not 409).
    reupload = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("keep_me.wav", dz_file.read_bytes(), "audio/wav")},
    )
    assert reupload.status_code == 201


def test_batch_delete_audio_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf, _dz = _setup_app(tmp_path, monkeypatch)
    r1 = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("one.wav", _make_real_wav_bytes(0.10), "audio/wav")},
    )
    r2 = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("two.wav", _make_real_wav_bytes(0.14), "audio/wav")},
    )
    assert r1.status_code == 201
    assert r2.status_code == 201
    id1, id2 = r1.json()["id"], r2.json()["id"]

    res = client.post(
        "/api/v1/projects/proj_01/audio:batch-delete",
        json={"audio_ids": [id1, id2, "missing_id"]},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["deleted_count"] == 2
    assert set(body["deleted_ids"]) == {id1, id2}
    assert client.get("/api/v1/projects/proj_01/audio").json() == []


def test_dual_mono_stereo_auto_collapses_to_single_channel_no_overlap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _sf, _dz = _setup_app(tmp_path, monkeypatch)

    # Create a 2-channel stereo WAV where L == R (dual-mono)
    buf = io.BytesIO()
    sr = 16000
    n_frames = int(0.3 * sr)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n_frames):
            val = int(12000 * math.sin(2 * math.pi * 440 * i / sr))
            frames.extend(struct.pack("<hh", val, val))
        wf.writeframes(bytes(frames))

    resp = client.post(
        "/api/v1/projects/proj_01/audio",
        files={"file": ("dual_mono.wav", buf.getvalue(), "audio/wav")},
    )
    assert resp.status_code == 201
    audio_id = resp.json()["id"]

    item = client.get("/api/v1/projects/proj_01/audio").json()[0]
    assert item["channels"] == 1
    wav_uris = [a["uri"] for a in item["artifacts"] if a["kind"] == "wav_16k"]
    assert len(wav_uris) == 1
    assert wav_uris[0].endswith("/16k.wav")

    segs = client.get(f"/api/v1/audio/{audio_id}/segments").json()
    assert len(segs) == 1
    assert segs[0]["speaker_local"] == "SPK_1"
