# Working State

## Completed (100% Verified)
- **Memory bank (3-tier CoALA + ACE)**: `GEMINI.md`, `.agents/memory/{architecture.md, pitfalls_and_decisions.md, state.md}`.
- **UI Design System & `/guide`**: `design-system/voicelabel-studio/`, `docs/design/ui-design-system.md`, grouped sidebar, `ContextualHelpDrawer` (`Shift+?`), `/guide`.
- **Stage 0 Infra & Media Ingest**: `infra/docker-compose.stage0.yml`, `infra/minio/{init-minio.sh, cors.json}`, `.gitattributes`, `start-dev.bat` (CRLF), `shared/src/vn_voice_shared/contracts/media.py`, `pipeline/src/voice_pipeline/adapters/normalize.py`, Alembic `0002_media_ingest_and_dedup.py`, CLI `sync_ingest`.
- **Real Silero VAD (CPU ONNX) + Thinklabs STT v1 + Audio Metrics + Unified `master` Export**:
  - `SileroVadAdapter` (dual-mono auto-collapse + midpoint rule), `ThinklabsSttAdapter` batch API, `compute_audio_metrics` (SNR/dBFS/clipping).
  - Alembic `0003_segment_audio_metrics_and_metadata.py`.
  - Unified 1-click `master` ZIP export (`dataset.csv` 29 cols: `start`, `end`, `asr_text`, `corrected_text`, `fixed`, no split, no WAV duplication).
- **JWT Auth, 4-role API RBAC, User/Member Management & Basic File Assignment**:
  - `backend/src/voice_api/core/security.py` (`argon2-cffi` + `PyJWT` with typed `access`/`refresh`/`media` tokens).
  - `backend/src/voice_api/api/deps.py` (`get_current_user`, `require_super_admin`, `require_project_roles`, `require_audio_access`, signed 15m media/export download tokens).
  - `backend/src/voice_api/api/routers/auth.py` (`/auth/login`, `/auth/refresh`, `/auth/me`, `/auth/change-password`, `/users`, `/projects`, `/projects/{id}/members`, `/audio/{id}:assign`, `/me/queue`, `/me/history`).
  - Auto-seed Super Admin when `users` empty (no forced first-login password change) + CLI `manage_users.py`.
  - Full RBAC & `user_id`/`last_editor_id` attribution on `ingest.py`, `workspace.py`, `exporter.py`.
  - Frontend: real `AuthContext`, auto-refresh API client, `RequireAuth`/`RequireRole` guards, `LoginPage`, optional Change Password modal, Super Admin User Management (`AdminConsolePage`), Project Create & Members (`ProjectsPage`), real Assignment (`FilesAndAssignPage`), personal Queue & History (`QueuePage`).

## Active Focus / Next Handoff
- Next: Multi-user Cross-Review workflow (sampling Red 100% / Yellow 30% / Green 10% on submit, Approve/Reject with `reviewer_id != last_editor_id`, reject rate > 20% escalation, Admin `reopen`), plus real `llm` & `diarization` when endpoints/weights are ready.
- Reminder: Never commit `.env` or `models/`.
