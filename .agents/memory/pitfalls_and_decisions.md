# Pitfalls & Decisions (Episodic Memory — ACE)

## Active Decisions
- [DEC-01][ACTIVE] **Prioritize `v3.docx` over `v1.0_spec_plan.md` on conflicts** — Why: user explicitly requested v3 as source of truth while keeping non-conflicting v1.0 details. Concrete choices: keep `transcript_drafts` + `PUT /segments/{id}/draft`; keep `tasks` + `GET /tasks/me` & `POST /tasks`; name table `asr_judgements`; keep 4 separate JSONB cols on `projects` (`label_schema`, `cut_params`, `review_sampling`, `model_config`); include `speakers`, `tts_eval_sets`, `tts_ratings` in schema; enforce v3 "Đúng" button rule. Rejected: dropping draft/task/TTS tables.
- [DEC-02][ACTIVE] **Service-oriented monorepo with `uv` workspace + `npm`; incremental `docs/`; defer Docker Compose & CI** — Why: clean separation for 3-person team (A: backend, B: pipeline, C: frontend) and aligns with user request to plan Compose incrementally without creating `docker-compose.yml` or GitHub Actions yet.
- [DEC-03][ACTIVE] **UI Design System: Minimalism/Swiss medical teal (`#0891B2`) + Ant Design v5 `ConfigProvider` + Modern Web Guidance accessibility** — Why: high-density workstation clarity for long clinical annotation sessions, offline-safe fonts, WCAG 2.2 AA compliance (native `<button>` chips, `:focus-visible`, `role="toolbar"`, `aria-live`, `prefers-reduced-motion`). Rejected: generic neon/purple gradients, emoji icons.
- [DEC-04][ACTIVE] **Use `String(64)` PKs & `JSON().with_variant(JSONB(), "postgresql")` in SQLAlchemy** — Why: supports both UUIDs and prefixed domain IDs (`aud_0042`, `seg_000123`), emits native Postgres `JSONB`/`ARRAY` in Alembic/Postgres while allowing fast in-memory SQLite unit tests without a running DB container in Sprint 0.
- [DEC-05][ACTIVE] **Pin React 18.3.x with Ant Design v5** — Why: avoids React 19 peer-dependency warnings/compatibility shims in Ant Design v5 during Sprint 0.

## Known Pitfalls & Root Causes
- [PIT-01][ACTIVE] **`Ctrl+Shift+N` hijacked by Chrome/Edge (incognito window) & Unikey/EVKey IME interference** -> Root cause: browser-reserved shortcuts & Vietnamese IME key capture on Windows -> Fix/Guard: use `Ctrl+Alt+N` as default for Create Segment, call `preventDefault()`, support customizable shortcuts per v3, and test manually on Chrome/Edge with Unikey/EVKey before pilot.
- [PIT-02][ACTIVE] **Data leakage in STT train/val/test splits** -> Root cause: splitting by segment puts the same speaker/conversation in train and test -> Fix/Guard: export STT must strictly split by `audio_file`.
- [PIT-03][ACTIVE] **Destroying human work via pipeline rerun** -> Root cause: rerunning VAD/segmentation overwrites segment boundaries & invalidates lineage -> Fix/Guard: API rejects `pipeline:rerun?step=vad` on any audio file with human edits.
- [PIT-04][ACTIVE] **Frontend opening 1-hour audio slowly (>3s)** -> Root cause: client-side full decoding & waveform peak computation -> Fix/Guard: serve precomputed server peaks + streaming presigned URL to `wavesurfer.js` v7.

## Superseded
- [DEC-00][SUPERSEDED by DEC-01] Dropping `transcript_drafts` and `tasks` tables per `v1.0_spec_plan.md` minimal scope.
