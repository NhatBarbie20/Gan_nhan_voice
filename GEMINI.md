# Project Rules: VoiceLabel Studio (Gan_nhan_voice)

## Commands (Exact)
- Sync Python workspace: `uv sync`
- Lint Python: `uv run ruff check .`
- Test Python: `uv run pytest -v`
- Run API dev server: `uv run uvicorn voice_api.main:app --reload --app-dir backend/src`
- Run Celery CPU worker: `uv run celery -A voice_pipeline.celery_app worker -Q cpu --loglevel=info`
- Run Celery GPU worker: `uv run celery -A voice_pipeline.celery_app worker -Q gpu --loglevel=info`
- Install frontend deps: `npm --prefix frontend install`
- Generate API types: `npm --prefix frontend run gen:api`
- Frontend dev server: `npm --prefix frontend run dev`
- Frontend typecheck: `npm --prefix frontend run typecheck`
- Start Stage 0 infra (PG/Redis/MinIO): `docker compose -f infra/docker-compose.stage0.yml --env-file .env up -d`
- Sync media via CLI: `uv run python -m voice_api.cli.sync_ingest dropzone|minio --project <id>`
- Frontend build: `npm --prefix frontend run build`

## Hard Conventions & Landmines
- **Conflict rule (`v3 > v1.0`)**: When `Kiến_trúc_hệ_thống_gán_nhãn_dữ_liệu_giọng_nói_STT_v3.docx` and `v1.0_spec_plan.md` conflict, **v3 wins**. Keep non-conflicting v1.0 additions (`segments.last_editor_id`, `segments.work_ms`, `audit_log.project_id`, `exports.manifest`, `audio_files.uri_16k` JSONB array for stereo).
- **100% On-Premise**: Zero external API calls at runtime; model weights (including gated `pyannote community-1`) must be pre-downloaded locally. Frontend CSS must work offline with local/system font fallbacks.
- **Immutable transcripts & optimistic locking**: Never overwrite `transcripts` rows (always append new version). Stale `segments.version` updates must return HTTP `409`.
- **RBAC enforced at API layer**: Return HTTP `403` for unauthorized calls. Enforce `reviewer_id != last_editor_id` (no self-review). Presigned media URLs expire in 15 minutes.
- **VAD rerun guard**: Never allow rerunning VAD/segmentation (`step=vad`) on an audio file that already has human edits.
- **STT export split**: Always split `train/val/test` by **`audio_file`**, never by segment (prevents speaker/dialogue leakage). Exclude tag `"thông tin cá nhân"` by default.
- **Editor shortcuts on Windows**: Always call `preventDefault()` and test Chrome/Edge with Unikey/EVKey. Default Create Segment to `Ctrl+Alt+N` (browsers hijack `Ctrl+Shift+N` for incognito), with user keymap customization supported per v3.
- **Button "Đúng" rule (v3)**: ASR has zero word errors (ignoring punctuation/case). Final text uses LLM line if LLM changed only punctuation/case; otherwise uses raw ASR line.
- **Python tooling**: Always use `uv` workspace commands, never global `pip`.
- **Dual-endpoint MinIO & Video Extract-only**: Use `MINIO_INTERNAL_ENDPOINT` for backend/worker traffic and `MINIO_PUBLIC_ENDPOINT` strictly to sign browser SigV4 presigned URLs (CORS + `HEAD` + `HTTP 206 Range`). Videos (`.mp4/.mov/.mkv/.webm/...`) use `ffmpeg -vn` extract-only (never duplicate raw video into `audio` bucket).
- **Current scope**: Stage 0 Compose (`infra/docker-compose.stage0.yml`) is ready; full Stage 1–3 app Compose & GitHub Actions CI are deferred (see `docs/infra/docker-compose-plan.md`).

## Memory Bank & Docs (Load on Demand)
- Architecture & invariants: `.agents/memory/architecture.md`
- Decisions & pitfalls (ACE): `.agents/memory/pitfalls_and_decisions.md`
- Current milestone state: `.agents/memory/state.md`
- Incremental specs & contracts: `docs/README.md`
- UI Design System: `docs/design/ui-design-system.md` and `design-system/voicelabel-studio/MASTER.md`
