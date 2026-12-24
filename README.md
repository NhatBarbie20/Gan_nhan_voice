# VoiceLabel Studio (`Gan_nhan_voice`)

Công cụ gán nhãn giọng nói tiếng Việt bán tự động, chạy **100% on-premise** — máy làm trước (chuẩn hóa, cắt đoạn VAD, diarization, ASR trên CPU, hậu xử lý LLM, phân loại ưu tiên), người sửa và duyệt.

| Phiên bản | Phạm vi | Trạng thái |
|---|---|---|
| **v1.0** | STT + Speaker Diarization, đánh giá ASR Đúng/Sai, lấy mẫu duyệt, export STT/RTTM/CSV | Sprint 0 + Stage 0 Ingest sẵn sàng |
| **v1.1** | Pha TTS: tuyển chọn tập sạch, chấm MOS 1–5 & A/B, bảng `speakers` toàn cục | Đã chuẩn bị sẵn schema & preview UI |
| **v1.2** | Kết nối Voice-to-Form: vòng dữ liệu liên tục, che PII, snapshot 4 tuần, MLflow | Tài liệu thiết kế trong `v3.docx` |

> **Nguồn chân lý:** `Kiến_trúc_hệ_thống_gán_nhãn_dữ_liệu_giọng_nói_STT_v3.docx` (**ưu tiên cao nhất khi xung đột với `v1.0_spec_plan.md`**).

---

## 1. Công nghệ & Kiến trúc

Hệ thống 3 tầng đóng gói dạng monorepo (Python 3.11+ `uv` workspace + Node/npm):

- **Frontend (`frontend/`)**: React 18, TypeScript, Vite, Ant Design v5, TanStack Query, `wavesurfer.js` v7, React Router v7, `openapi-typescript`. Font có fallback hệ thống 100% offline.
- **Backend API (`backend/`)**: FastAPI, SQLAlchemy 2.0, Alembic, Pydantic v2, `boto3` (dual-endpoint MinIO/S3), PostgreSQL 16 (JSONB), MinIO (presigned URL hết hạn 15 phút).
- **AI Pipeline (`pipeline/`)**: Celery + Redis tách 2 queue:
  - `cpu`: `normalize` (`ffmpeg -vn` hỗ trợ audio + video extract-only), `vad`, `asr` (int8), `classify`
  - `gpu`: `diarization` (`pyannote community-1` offline), `llm`
- **Thư viện chung (`shared/`)**: package `vn-voice-shared` chứa Pydantic v2 contracts cho adapter pipeline, danh sách định dạng audio/video & lệnh `ffmpeg`, bộ chuẩn hóa văn bản tiếng Việt theo luật, `compute_wer` và quy tắc nút **Đúng** v3.

---

## 2. Cấu trúc Monorepo

| Đường dẫn | Vai trò |
|---|---|
| `backend/` | FastAPI (`/health`, ingest Drop-zone/MinIO/Webhook, stub `/api/v1`), 20 bảng SQLAlchemy v3, Alembic `0001`–`0002`, CLI `sync_ingest` |
| `pipeline/` | Celery worker (`cpu`/`gpu`), `FfmpegNormalizeAdapter` (extract-only video), 6 adapter interface, `StubPipelineRunner`, guardrail LLM 15% |
| `shared/` | `vn-voice-shared`: hợp đồng pipeline & media Pydantic v2 + chuẩn hóa tiếng Việt + WER |
| `frontend/` | React 18 + Ant Design v5 + `wavesurfer.js` v7, 15 màn hình bám mockup v3 + `/guide` + Drawer trợ giúp nhanh |
| `docs/` | Tài liệu incremental, hợp đồng DB/OpenAPI/Adapter, mẫu JSON & lộ trình Compose |
| `configs/` | File mẫu cấu hình model cục bộ (`models.example.yaml`) |
| `infra/` | Docker Compose Stage 0 (`postgres`, `redis`, `minio` CORS/Range/Webhook) + script init MinIO |
| `design-system/` | Design tokens & `MASTER.md` sinh từ `ui-ux-pro-max` |
| `.agents/memory/` | Bộ nhớ 3 tầng CoALA + ACE (`architecture`, `pitfalls_and_decisions`, `state`) |

---

## 3. Cài đặt & Khởi chạy nhanh (Quick Start)

> **Windows:** Có thể bấm đúp **`start-dev.bat`** ở thư mục gốc để tự động tạo `.env` (nếu thiếu), cài dependency (nếu thiếu `.venv`/`node_modules`) và mở đồng thời 2 cửa sổ Backend (`:8000`) + Frontend (`:5173`).

### Yêu cầu môi trường
- Python `>= 3.11` và [`uv`](https://docs.astral.sh/uv/)
- Node.js `>= 20` và `npm`
- Docker & Docker Compose (để chạy hạ tầng Stage 0)

### 1. Biến môi trường
Sao chép file mẫu để cấu hình local (**tuyệt đối không commit file `.env`**):

```pwsh
Copy-Item .env.example .env
```

### 2. Hạ tầng Docker Compose Stage 0 (Postgres + Redis + MinIO CORS/Range)

```pwsh
docker compose -f infra/docker-compose.stage0.yml --env-file .env up -d
```

- Postgres: `localhost:5432` · Redis: `localhost:6379`
- MinIO API: `localhost:9000` · MinIO Console: `localhost:9001`
- Script `infra/minio/init-minio.sh` tự tạo 3 bucket (`incoming`, `audio`, `exports`), bật **versioning** cho `audio` và `exports`, và bật sẵn **CORS** (`MINIO_API_CORS_ALLOW_ORIGIN`) hỗ trợ **`HEAD`** + **`HTTP 206 Partial Content` (byte-range streaming)**.
- **Lưu ý quan trọng về dual-endpoint MinIO:**
  - `MINIO_INTERNAL_ENDPOINT`: địa chỉ API/Worker gọi vào MinIO (trong Docker: `http://minio:9000`).
  - `MINIO_PUBLIC_ENDPOINT`: địa chỉ **trình duyệt** truy cập được (vd: `http://localhost:9000` hoặc `https://media.internal.local`), dùng **riêng** để ký Presigned URL SigV4 (tránh lỗi sai chữ ký Host khi tải audio).

### 3. Python workspace (`shared`, `backend`, `pipeline`)

```pwsh
uv sync
uv run ruff check .
uv run pytest -v

# Chạy migration (khi đã bật Postgres Stage 0)
cd backend && uv run alembic upgrade head && cd ..

# Chạy FastAPI dev server (http://localhost:8000/health và /docs)
uv run uvicorn voice_api.main:app --reload --app-dir backend/src

# Chạy Celery worker (khi đã bật Redis)
uv run celery -A voice_pipeline.celery_app worker -Q cpu --loglevel=info
uv run celery -A voice_pipeline.celery_app worker -Q gpu --loglevel=info
```

### 4. Frontend (`frontend/`)

```pwsh
cd frontend
npm install
npm run gen:api   # Sinh TypeScript types từ docs/contracts/openapi.yaml
npm run dev       # http://localhost:5173 (và /guide)
npm run typecheck
npm run build
```

### Tài khoản mặc định (Dev) & Quản trị User (CLI)
Khi database chưa có tài khoản nào, Backend tự động tạo 1 tài khoản Super admin từ biến môi trường trong `.env` (không ép đổi mật khẩu lần đầu):
- Email mặc định: `admin@voicelabel.local` (`INITIAL_SUPERADMIN_EMAIL`)
- Mật khẩu mặc định: `Admin@123456` (`INITIAL_SUPERADMIN_PASSWORD`)

Quản lý user bằng CLI:
```pwsh
uv run python -m voice_api.cli.manage_users create --email ann@company.local --password "UserPass123" --name "Annotator" --project proj_01 --role annotator
uv run python -m voice_api.cli.manage_users reset-password --email admin@voicelabel.local --password "NewPassword123" --activate
```

### Đường dẫn local chính
- API Health: `http://localhost:8000/health` · OpenAPI Docs: `http://localhost:8000/docs`
- Web App: `http://localhost:5173` · Đăng nhập: `http://localhost:5173/login`
- **Trung tâm hướng dẫn**: `http://localhost:5173/guide` (hoặc nhấn **`Shift+?`** ở mọi màn hình)

---

## 4. Đưa dữ liệu Audio / Video lên Server (Code tách rời Data)

Không đưa file media vào Git. Hệ thống hỗ trợ **2 đường nhập hàng loạt chuẩn production** (cùng đường upload lẻ trên web):

### Cách 1: Thư mục "Drop-zone" trên server + Nút Sync / CLI *(Dễ nhất)*
1. Người vận hành trên server copy/rsync file vào thư mục quy ước (trong Docker mount chỉ đọc `:ro` tới `DROPZONE_ROOT`):
   ```bash
   rsync -av /nguon_data/ /srv/voicelabel/incoming/<project_id>/
   ```
2. Kích hoạt quét bằng **1 trong 3 cách**:
   - Bấm nút **"Quét thư mục Drop-zone (Sync)"** tại màn **File & Phân công** trên web.
   - Gọi API: `POST /api/v1/projects/{project_id}/ingest/dropzone:sync` (hỗ trợ `"dry_run": true`).
   - Chạy CLI / cron:
     ```pwsh
     uv run python -m voice_api.cli.sync_ingest dropzone --project <project_id>
     ```
3. Hệ thống tự chống **Path Traversal**, bỏ qua file ẩn/file tạm (`.part`, `.tmp`), tính **SHA-256** chống trùng lặp và tạo job `normalize`.

### Cách 2: Đẩy thẳng vào MinIO Bucket (`incoming/`) + Webhook / Sync *(Chuẩn Label Studio)*
1. Đẩy cả thư mục thẳng lên MinIO (không tốn RAM của FastAPI):
   ```bash
   mc alias set local http://localhost:9000 minioadmin minioadmin
   mc mirror /nguon_data/ local/incoming/<project_id>/
   ```
2. Kích hoạt xử lý bằng **1 trong 2 cơ chế**:
   - **Tự động (Webhook):** đặt `ENABLE_MINIO_WEBHOOK=on` và `MINIO_WEBHOOK_TOKEN=...` trong `.env` → MinIO tự gọi `POST /api/v1/webhooks/minio` (xác thực Bearer token, idempotent).
   - **Chủ động (Sync dự phòng):** bấm **"Sync từ MinIO"** trên web, gọi `POST /api/v1/projects/{project_id}/ingest/minio:sync`, hoặc chạy:
     ```pwsh
     uv run python -m voice_api.cli.sync_ingest minio --project <project_id>
     ```

### Định dạng hỗ trợ & Chế độ Video Extract-only
- **Audio:** `.wav`, `.mp3`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`, `.wma`, `.amr`, `.aiff`
- **Video (Extract-only):** `.mp4`, `.mov`, `.mkv`, `.webm`, `.avi`, `.m4v`, `.ts`, `.3gp`
  - Bước `normalize` (`FfmpegNormalizeAdapter`) chạy **`ffmpeg -vn`** để tách audio gốc lossless (FLAC cho TTS v1.1) + WAV 16 kHz mono/stereo tách kênh (cho VAD/ASR) + peaks JSON. **Không copy nhân đôi file video nặng vào bucket `audio`** (~tiết kiệm ~90% dung lượng).

### Kiểm chứng CORS + `HEAD` + `HTTP 206 Range` trên MinIO
```bash
curl -I -H "Origin: http://localhost:5173" "<PRESIGNED_GET_URL>"
curl -sS -o /dev/null -D - -H "Origin: http://localhost:5173" -H "Range: bytes=0-1023" "<PRESIGNED_GET_URL>"
# Kỳ vọng: HTTP/1.1 206 Partial Content, Accept-Ranges: bytes, Access-Control-Allow-Origin
```

---

## 5. Quy tắc nghiệp vụ cốt lõi

- **Ưu tiên `v3 > v1.0`**: Giữ `transcript_drafts`, `tasks`, `asr_judgements`, 4 cột JSONB tách biệt trên `projects`, `speakers`, `tts_eval_sets`/`tts_ratings` và quy tắc nút **Đúng** v3; giữ bổ sung không xung đột từ v1.0 (`segments.last_editor_id`, `work_ms`, `audit_log.project_id`, `exports.manifest`, `uri_16k` JSONB array cho stereo).
- **100% On-Premise**: Không gọi API ngoài lúc runtime; trọng số model (kể cả gated model như `pyannote community-1`) tải sẵn cục bộ.
- **Transcript bất biến & khóa phiên bản**: Không ghi đè dòng cũ trong `transcripts` (chỉ append); gửi `segments.version` cũ trả HTTP **`409`**.
- **RBAC tầng API**: Gọi ngoài quyền trả HTTP **`403`**; cấm tự duyệt (`reviewer_id != last_editor_id`); presigned media URL hết hạn sau 15 phút.
- **Bảo vệ dữ liệu khi chạy lại pipeline**: Cấm chạy lại bước cắt đoạn (`step=vad`) trên file đã có người gán nhãn sửa.
- **Export STT chống rò rỉ**: Chia `train/val/test` bắt buộc theo **`audio_file`**; mặc định loại tag `"thông tin cá nhân"`.
- **Nút "Đúng" (v3)**: ASR không sai từ nào (bỏ dấu câu/chữ hoa). Bản cuối lấy dòng LLM nếu LLM chỉ đổi dấu câu/chữ hoa; ngược lại lấy nguyên dòng ASR.
- **Phím tắt Windows**: Luôn gọi `preventDefault()` và kiểm thử trên Chrome/Edge với **Unikey/EVKey**. Mặc định Tạo đoạn dùng **`Ctrl+Alt+N`**.

---

## 6. Tài liệu kỹ thuật (`docs/`)

- [Chỉ mục tài liệu & bảng phân giải xung đột `v3 > v1.0`](docs/README.md)
- [Lộ trình phát triển incremental `Inc-0` → `Inc-5`](docs/increments/roadmap.md)
- [Tổng quan kiến trúc, RBAC 4 vai trò & state machine 7 trạng thái](docs/architecture/system-overview.md)
- [Hợp đồng Database Schema (20 bảng PostgreSQL 16)](docs/contracts/database-schema.md)
- [Hợp đồng REST API (OpenAPI 3.1.0)](docs/contracts/openapi.yaml)
- [Hợp đồng Adapter Pipeline 6 bước & định dạng media](docs/contracts/adapter-contract.md)
- [Hệ thống thiết kế UI & Accessibility (WCAG 2.2 AA)](docs/design/ui-design-system.md)
- [Hướng dẫn cấu trúc CSV/JSONL & cắt ghép dữ liệu khi train (ASR/TTS/Diar/LLM)](docs/data/export-schema-and-training-guide.md)
- [Kế hoạch Docker Compose incremental (Stage 0 → Stage 3)](docs/infra/docker-compose-plan.md)
