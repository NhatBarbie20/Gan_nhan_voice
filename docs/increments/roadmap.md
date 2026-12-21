# Lộ trình phát triển Incremental (`Inc-0` → `Inc-5`)

Mỗi increment tạo ra một lát cắt chạy được và kiểm thử được. Đội 3 người: **A** (Backend/Infra), **B** (AI Pipeline), **C** (Frontend).

## `Inc-0` — Sprint 0: Nền móng & Hợp đồng (21–25/12/2026) · **Mốc M0: 23/12**
- Bộ nhớ 3 tầng (`GEMINI.md`, `.agents/memory/`), thư mục `docs/` incremental, design system (`design-system/voicelabel-studio/`).
- Khóa hợp đồng: `database-schema.md`, `openapi.yaml`, `adapter-contract.md`, `sample-pipeline-output.json`.
- Khung monorepo chạy được: `shared/` (Pydantic contract + text norm skeleton), `backend/` (FastAPI + 20 bảng SQLAlchemy + Alembic `0001`), `pipeline/` (Celery `cpu`/`gpu` queue + stub adapters), `frontend/` (React 18 + Ant Design v5 + `wavesurfer.js` v7 + giao diện 15 màn hình bám mockup v3 trên dữ liệu mẫu).
- **Chưa làm ở Inc-0**: `docker-compose.yml`, GitHub Actions CI, model AI thật, kết nối DB/MinIO live.

## `Inc-1` — Sprint 1: Auth/RBAC + Ingest/VAD/ASR + Editor cơ bản (28/12/2026–08/01/2027)
- Compose Stage 0 (Postgres + MinIO + Redis) và Stage 1 (`api` + `worker-cpu`).
- Backend: Auth JWT (access 30 phút + refresh), bcrypt, RBAC middleware 4 vai trò, CRUD users/projects/members, upload multipart + presigned URL 15 phút, điều phối Celery jobs.
- Pipeline: Chuẩn hóa ffmpeg (mono/stereo, SNR, peaks), Silero VAD cắt đoạn theo luật, benchmark 2–3 ASR CPU int8 (task B5), worker ASR có word timestamps.
- Frontend: Đăng nhập thật, danh sách project, upload file, Editor tải waveform peaks + audio stream, hiển thị danh sách đoạn.

## `Inc-2` — Sprint 2: Sửa transcript, Verdict, LLM & Phân loại màu (11–22/01/2027) · **Mốc M1: 22/01**
- Backend: `PUT /segments/{id}/draft`, `PUT /segments/{id}/transcript` (append-only + `version` 409), `POST /segments/{id}/verdict`, `PATCH /segments/{id}`, split/merge/create/discard + `segment_lineage`.
- Pipeline: Hoàn thiện `vn_voice_shared.text_norm` (đổi số/ngày/giờ/đơn vị tiếng Việt sang dạng đọc), adapter LLM + guardrail 15% WER + sinh `text_spoken`, phân loại Đỏ/Vàng/Xanh.
- Frontend: Vùng sửa 2 dòng + diff highlights + click-từ-để-nghe, nút Đúng/Sai + loại lỗi, tự lưu nháp 10s, tách/ghép/tạo/loại trên waveform, màn File & Project hoàn chỉnh.
- **Demo M1**: Luồng end-to-end upload → pipeline → gán nhãn → lưu.

## `Inc-3` — Sprint 3–4: Diarization, Duyệt chéo, Export & Go-live v1.0 (25/01–19/03/2027)
- Sprint 3 (25/01–03/02): Diarization (`pyannote community-1` offline, tách điểm đổi speaker, stereo channel mapping), `file_speakers` + gán role `Alt+1…9`, `POST /audio/{id}:submit` lấy mẫu Đỏ 100% / Vàng 30% / Xanh 10%, `POST /reviews` (chặn tự duyệt, ngưỡng Reject 20%), `POST /segments/{id}:reopen`, Export STT (JSONL chia theo file + WAV + manifest).
- *Nghỉ Tết (~04–12/02/2027)*.
- Sprint 4 (15–26/02 · **M2 Đóng băng**): Export RTTM+UEM, CSV đánh giá ASR, Dashboard thật, Audit log, hiệu năng 10h audio & mở file 1h < 3s, Compose Stage 2 (`--profile gpu`) & Stage 3 (Sentry, backup PG + thử khôi phục, MinIO versioning).
- Pilot (01–12/03 · **M3 Go/No-Go**) & Go-live (**M4: 19/03**, dự phòng 22–31/03).

## `Inc-4` — v1.1: Pha TTS & Speaker toàn cục (Sau v1.0)
- Kích hoạt bảng `speakers` toàn cục (gợi ý nối bằng speaker embedding, người xác nhận).
- Màn 15 (TTS): tab **Tuyển chọn** (lọc 1 speaker, không overlap, SNR ≥ 30 dB, 1–15s, ≥ 22,05 kHz, `synthetic=false`) và tab **Đánh giá** (MOS 1–5, bôi đen từ đọc sai, A/B blind ngẫu nhiên).
- Export `metadata.csv` kiểu LJSpeech + WAV theo speaker gốc; audio đạt MOS ≥ 4 quay lại STT với `synthetic=true`.

## `Inc-5` — v1.2: Vòng dữ liệu liên tục với Voice-to-Form
- Thêm bảng `product_sessions`, `field_feedback`, `dataset_snapshots`, `model_versions` và API `POST /ingest/sessions` (idempotent), `GET /registry/models?stage=production`, `POST /rounds`.
- Che PII (rule + NER), lấy tín hiệu miễn phí từ form bác sĩ sửa, màn Đối chiếu form, snapshot 4 tuần (DVC/lakeFS trên MinIO), MLflow (`shadow → canary → production`).
