# System Architecture (Semantic Memory)

## Purpose & Stack
- **Purpose**: Semi-automated, 100% on-premise Vietnamese speech annotation tool for **STT**, **Speaker Diarization**, and **TTS** (v1.1) with future **Voice-to-Form** continuous data loop (v1.2).
- **Stack**:
  - Frontend: React 18 + TypeScript, Vite, Ant Design v5, TanStack Query, `wavesurfer.js` v7, React Router v7.
  - Backend: FastAPI, SQLAlchemy 2.0, Alembic, Pydantic v2, PostgreSQL 16 (JSONB), MinIO (S3 presigned 15m), Redis.
  - Pipeline: Celery + Redis (`cpu` queue for normalize/VAD/ASR/classify, `gpu` queue for diarization/LLM), `shared` library (`vn_voice_shared`).
  - Workspace: Python 3.11 `uv` workspace (`shared`, `backend`, `pipeline`) + `npm` (`frontend`).

## Core Flows & Invariants
1. **Pipeline 6 Steps (via fixed adapter contract)**: `normalize` (ffmpeg 16kHz mono / stereo channel split, SNR, peaks) -> `vad` (Silero, silence>=300ms, 3-15s target, max 20s, 150ms pad; merge <1s if gap <300ms) -> `diarization` (optional, `pyannote community-1` offline; stereo skips and uses channel as speaker) -> `asr` (CPU int8, word timestamps + probs or forced alignment) -> `llm` (punctuation/case/spelling/spoken form; reject if reading-form WER vs ASR > 15%) -> `classify` (`green`: avg>=0.8, min>=0.5, punct/case only; `red`: avg<0.6, LLM rejected, overlap, or SNR<10dB; else `yellow`).
   - Invariant: Segments become visible to annotators only after all 6 steps finish.
   - Invariant: Never rerun `vad` on files with human edits.
2. **Segment State Machine (7 states)**: `pending -> todo -> editing -> (in_review -> approved | editing) | accepted`, plus `discarded` from `todo`/`editing`.
   - Split/merge/create always creates new segment(s) in `editing`, marks old segment `superseded=true`, logs `segment_lineage`, and invalidates old verdicts/reviews. Merge rejects different speakers; warns if >20s.
   - Sampling on submit (default): Red 100%, Yellow 30%, Green 10%. If file Reject rate > 20%, escalate entire file to 100% review. Only Admin can `reopen` `approved`/`accepted`.
3. **RBAC (4 roles)**: `is_super_admin` flag on `users` (global); `admin`/`reviewer`/`annotator` scoped per project via `user_project_roles`.
   - Invariant: Enforced at API (`403`); `reviewer_id != last_editor_id`; audio access restricted to assigned files/segments.
4. **Shared Text Normalization**: All WER calculations (LLM 15% guardrail, `asr_judgements.wer_vs_final`, Review reading-form diff) route through `vn_voice_shared.text_norm`.

## Key Contracts & Boundaries
- OpenAPI 3.1 contract: `docs/contracts/openapi.yaml`
- DB Schema (20 v3 tables): `docs/contracts/database-schema.md` & `backend/src/voice_api/db/models/`
- Pipeline Adapter Contract: `docs/contracts/adapter-contract.md`, `docs/contracts/sample-pipeline-output.json`, `shared/src/vn_voice_shared/contracts/pipeline.py`, `shared/src/vn_voice_shared/contracts/media.py`
- Media Ingest & Dual-Endpoint Storage: `backend/src/voice_api/services/{storage.py, ingest.py}`, `backend/src/voice_api/api/routers/ingest.py`, `infra/docker-compose.stage0.yml`
- Text Norm & Verdict Logic: `shared/src/vn_voice_shared/text_norm/normalizer.py`
- UI Design System: `docs/design/ui-design-system.md` & `design-system/voicelabel-studio/`
