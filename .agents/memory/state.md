# Working State

## Completed (100% Verified)
- **Memory bank (3-tier CoALA + ACE)**: `GEMINI.md` (36 lines), `.agents/memory/{architecture.md, pitfalls_and_decisions.md, state.md}`.
- **UI Design System & `/guide`**: `design-system/voicelabel-studio/`, `docs/design/ui-design-system.md`, grouped sidebar, `ContextualHelpDrawer` (`Shift+?`), `/guide`, interactive `EditorPage` & `ReviewPage`.
- **Stage 0 Infra & Media Ingest**: `infra/docker-compose.stage0.yml`, `infra/minio/{init-minio.sh, cors.json}`, `.gitattributes`, `start-dev.bat` (CRLF), `shared/src/vn_voice_shared/contracts/media.py`, `pipeline/src/voice_pipeline/adapters/normalize.py`, Alembic `0002_media_ingest_and_dedup.py`, CLI `sync_ingest`.
- **Freeze Fix + Real Silero VAD (CPU ONNX) + Real Thinklabs STT v1**:
  - Upload freeze resolved (`PIT-07`): fast-fail MinIO TCP probe (`< 1ms` when offline), `boto3` `connect_timeout=1s, max_attempts=1`, SQLite WAL + `busy_timeout=15000`, `run_in_threadpool` on uploads, bounded `ThreadPoolExecutor(max_workers=2)` with short-lived DB sessions, frontend `AbortSignal.timeout`.
  - Real `SileroVadAdapter` (`onnxruntime` + `numpy`, `models/vad/silero_vad.onnx` 2.2 MB, gitignored via `/models/`).
  - Real `ThinklabsSttAdapter` (`/stt/v1/transcribe-batch`, `VOICE_API_KEY` strictly in local `.env`).
  - Honest `not_ready` step state for unimplemented `diarization` (mono) & `llm` (stereo `diarization` = `skipped`); `classify` assigns `yellow` honestly (no word confidence yet) or `red` if empty.
  - Real DB persistence for `FileSpeaker`, `Segment`, `Transcript(source="asr")` + `GET /api/v1/audio/{id}/segments` & `/speakers` + live table inside `AudioDetailDrawer`.
- **Checks passed**: `ruff check .` (0 errors), `pytest -v` (52/52 passed), `gen:api` (OK), `tsc --noEmit` (0 errors), `vite build` (OK, `17.20s`).

## Active Focus / Next Handoff
- Next: connect `EditorPage` directly to real `GET /api/v1/audio/{id}/segments` + real `peaks.json` & audio playback (instead of `aud_0042` mock data); integrate real `llm` & `diarization` when endpoints/weights are ready; real Auth JWT/RBAC.
- Reminder: `.gitignore` fixed (`data/` → `/data/`, added `/models/`). Never commit `.env` or `models/`.
