# Hợp đồng Database Schema (PostgreSQL 16 — Bám v3)

Toàn bộ thời gian segment/overlap lưu bằng **millisecond (`*_ms`)** tính theo file gốc.
Khóa chính dùng `VARCHAR(64)` (mặc định UUID string, tương thích cả ID có tiền tố như `aud_0042`, `seg_000123`).
Trong SQLAlchemy, các cột `JSONB` và `ARRAY` dùng biến thể `with_variant(..., "postgresql")` để Alembic sinh đúng kiểu gốc PostgreSQL đồng thời vẫn chạy test SQLite in-memory nhanh ở Sprint 0.

## Nhóm 1: Tài khoản, Phân quyền & Model (v1.0)

| Bảng | Cột chính | Ràng buộc / Ghi chú |
|---|---|---|
| `users` | `id`, `email`, `full_name`, `password_hash`, `is_super_admin`, `active`, `must_change_password`, `created_at` | `email` UNIQUE. `is_super_admin` tách khỏi vai trò project. |
| `user_project_roles` | `id`, `user_id` (FK), `project_id` (FK), `role` (`admin`/`reviewer`/`annotator`), `created_at` | UNIQUE(`user_id`, `project_id`). |
| `models` | `id`, `kind` (`vad`/`diar`/`asr`/`llm`/`tts`), `name`, `version`, `license`, `local_path`, `cpu_threads`, `enabled`, `config` (JSONB) | UNIQUE(`kind`, `name`, `version`). Super admin bật/tắt. |
| `projects` | `id`, `name`, `description`, `purposes` (ARRAY: `stt`/`diar`/`tts`), `label_schema` (JSONB), `cut_params` (JSONB), `review_sampling` (JSONB), `model_config` (JSONB), `guideline_url`, `created_at` | Giữ đủ 4 cột JSONB tách biệt theo v3. |

## Nhóm 2: Audio, Speaker & Pipeline Jobs (v1.0 + sẵn cột v1.1)

| Bảng | Cột chính | Ràng buộc / Ghi chú |
|---|---|---|
| `audio_files` | `id`, `project_id` (FK), `name`, `uri_original`, `uri_16k` (JSONB array), `uri_peaks`, `duration_s`, `sample_rate`, `channels`, `codec`, `snr_db`, `source` (`upload`/`dropzone`/`minio_sync`/`minio_webhook`), `source_key`, `content_hash`, `media_kind` (`audio`/`video`), `original_ext`, `language`, `domain`, `recorded_at`, `consent_ok`, `synthetic`, `status`, `assignee_id` (FK nullable), `due_at`, `submitted_at`, `created_at` | `uri_16k` là mảng (stereo = 2 URI). INDEX(`project_id`, `content_hash`) & (`project_id`, `source_key`) chống trùng ingest. `language`/`domain` hỗ trợ lọc tập train đa miền. `synthetic=true` cho audio TTS. |
| `speakers` *(v1.1)* | `id`, `project_id` (FK), `code`, `role`, `gender`, `age_group`, `dialect`, `created_at` | UNIQUE(`project_id`, `code`). Danh tính toàn cục; thông tin nhân khẩu chỉ khi có đồng ý. |
| `file_speakers` | `id`, `audio_id` (FK), `local_label`, `speaker_id` (FK `speakers.id` nullable), `role` | UNIQUE(`audio_id`, `local_label`). Gán `role` một lần áp cho cả file. |
| `jobs` | `id`, `audio_id` (FK), `step` (`normalize`/`vad`/`diarization`/`asr`/`llm`/`classify`), `state` (`queued`/`running`/`succeeded`/`failed`/`skipped`), `error`, `started_at`, `finished_at` | INDEX(`audio_id`, `step`). |

## Nhóm 3: Segments, Transcripts & Đánh giá ASR (v1.0)

| Bảng | Cột chính | Ràng buộc / Ghi chú |
|---|---|---|
| `segments` | `id`, `audio_id` (FK), `channel`, `file_speaker_id` (FK nullable), `vad_start_ms`, `vad_end_ms`, `start_ms`, `end_ms`, `status`, `priority`, `overlap`, `tags` (ARRAY), `note`, `current_transcript_id`, `last_editor_id` (FK nullable), `reviewer_id` (FK nullable), `version`, `superseded`, `work_ms`, `audio_metrics` (JSONB), `created_at`, `updated_at` | INDEX(`audio_id`, `status`), INDEX(`audio_id`, `priority`). `audio_metrics` lưu `snr_db`, `rms_dbfs`, `peak_dbfs`, `clipping_ratio`, `duration_s`. `version` chống ghi đè (HTTP 409). |
| `segment_lineage` | `id`, `child_id` (FK), `parent_id` (FK nullable), `op` (`split`/`merge`/`create`), `created_at` | Đoạn ghép có nhiều dòng cha. |
| `overlap_regions` | `id`, `audio_id` (FK), `start_ms`, `end_ms`, `file_speaker_ids` (ARRAY) | Dùng khi export RTTM. |
| `transcripts` | `id`, `segment_id` (FK), `source` (`asr`/`llm`/`human`/`asr_import`), `text`, `text_spoken`, `words` (JSONB), `aligned_by` (`asr`/`forced`/`manual`), `model_version`, `created_by` (FK nullable), `created_at` | **Append-only**: không bao giờ ghi đè. |
| `transcript_drafts` | `id`, `segment_id` (FK), `user_id` (FK), `text`, `text_spoken`, `updated_at` | UNIQUE(`segment_id`, `user_id`). Tự lưu nháp ghi đè theo v3. |
| `asr_judgements` | `id`, `segment_id` (FK), `verdict` (`correct`/`incorrect`), `error_types` (ARRAY), `wer_vs_final`, `user_id` (FK nullable), `created_at` | Tên bảng bám v3; lưu kết quả chấm Đúng/Sai bản ASR. |

## Nhóm 4: Giao việc, Duyệt chéo, Audit & Export (v1.0)

| Bảng | Cột chính | Ràng buộc / Ghi chú |
|---|---|---|
| `tasks` | `id`, `project_id` (FK), `audio_id` (FK), `assignee_id` (FK), `type` (`annotate`/`review`), `segment_ids` (ARRAY), `due_at`, `state` (`todo`/`in_progress`/`done`/`cancelled`), `created_at` | INDEX(`assignee_id`, `state`). Theo v3: `annotate` giao theo file; `review` tự tạo khi nộp file. |
| `reviews` | `id`, `segment_id` (FK), `reviewer_id` (FK), `decision` (`approve`/`reject`), `reason`, `created_at` | API chặn `reviewer_id == segment.last_editor_id`. |
| `audit_log` | `id`, `user_id` (FK nullable), `project_id` (FK nullable), `entity`, `entity_id`, `action`, `before` (JSONB), `after` (JSONB), `at` | INDEX(`project_id`, `at`). |
| `exports` | `id`, `project_id` (FK), `format` (`stt`/`rttm`/`asr_eval`/`tts`), `filter` (JSONB), `schema_version`, `uri`, `manifest` (JSONB), `created_by` (FK), `created_at` | Snapshot có version + manifest tái lập. |

## Nhóm 5: Pha TTS (v1.1 — Tạo sẵn bảng theo v3)

| Bảng | Cột chính | Ràng buộc / Ghi chú |
|---|---|---|
| `tts_eval_sets` | `id`, `project_id` (FK), `name`, `sentences` (JSONB), `created_by` (FK nullable), `created_at` | Bộ câu kiểm tra cho tab Đánh giá TTS. |
| `tts_ratings` | `id`, `eval_set_id` (FK), `item_id`, `model_id` (FK `models.id` nullable), `rater_id` (FK), `mos`, `ab_choice`, `error_words` (JSONB), `created_at` | `mos` từ 1–5; `ab_choice` (`A`/`B`/`tie`). |

## Bảng dành cho v1.2 (Chưa tạo ở migration `0001`)
`product_sessions`, `field_feedback`, `dataset_snapshots`, `model_versions` (xem `v3.docx` trang 21–22).
