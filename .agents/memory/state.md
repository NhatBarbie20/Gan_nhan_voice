# Working State

## Completed (100% Verified)
- **Memory bank (3-tier CoALA + ACE)**: `GEMINI.md` (33 lines), `.agents/memory/{architecture.md, pitfalls_and_decisions.md, state.md}`.
- **UI Design System**: `design-system/voicelabel-studio/{MASTER.md, tokens.css, tokens.json}`, `docs/design/ui-design-system.md` (WCAG 2.2 AA, offline-safe fonts, `/guide` + contextual Help Drawer).
- **Incremental docs & M0 contracts**: `docs/README.md`, `docs/increments/roadmap.md`, `docs/architecture/system-overview.md`, `docs/contracts/{database-schema.md, openapi.yaml, adapter-contract.md, sample-pipeline-output.json}`, `docs/infra/docker-compose-plan.md`, `infra/README.md`.
- **Workspace & Shared lib (`shared/`)**: `uv` workspace `pyproject.toml`, `.env.example`, `configs/models.example.yaml`, `vn_voice_shared` (Pydantic v2 contracts + Vietnamese normalizer/WER/v3 verdict rule).
- **Backend skeleton (`backend/`)**: FastAPI app (`GET /health` + stub `/api/v1` routers), 20 SQLAlchemy 2.0 v3 tables, Alembic `0001_initial_v3_schema.py`.
- **Pipeline skeleton (`pipeline/`)**: Celery app (`cpu` / `gpu` queues), 6 abstract step adapters, `StubPipelineRunner`, v3 priority & LLM 15% WER guardrail helpers.
- **Frontend UX & `/guide` (`frontend/`)**: Grouped role-aware sidebar with badges, compact sticky header with `Hướng dẫn (?)` button + `Shift+?` contextual `ContextualHelpDrawer`, `<AntdApp>` toast + `aria-live="polite"` notifications, interactive `EditorPage` (live playhead, real shortcuts `Ctrl+Space`/`Ctrl+Enter`/`Ctrl+Shift+Enter`/`Ctrl+K`/`Ctrl+M`/`Ctrl+Alt+N`/`Ctrl+Delete`/`Alt+1..3`, v3 "Đúng" rule, split/merge speaker guard, role sync across file, collapsible spoken-form `<details>`), interactive `ReviewPage` (4-item queue, ASR/LLM diff toggle, Reject > 20% alert, `A`/`R` shortcuts), polished `Dashboard`/`Queue`/`Projects`/`Files`/`Export`/`Admin`, and full `/guide` center (`role workflows`, `screen guides`, `rules`, `shortcuts`, `FAQ`).
- **Checks passed**: `ruff check .` (0 errors), `pytest -v` (11/11 passed), `tsc --noEmit` (0 errors), `vite build` (OK, `9.38s`).

## Active Focus / Next Handoff
- Next (Sprint 1): Compose Stage 0 (Postgres/MinIO/Redis), real JWT/RBAC middleware, MinIO presigned upload/media, CPU ASR int8 benchmark (task B5), live `wavesurfer.js` v7 peaks/regions + Unikey/EVKey shortcut testing.
- Open items: server CPU/GPU specs, internal LLM endpoint/throughput, NĐ 13/2023 consent policy.
- Deferred by design: `docker-compose.yml` & GitHub Actions CI.
