# VoiceLabel Studio (`Gan_nhan_voice`)

Công cụ gán nhãn giọng nói tiếng Việt bán tự động, chạy **100% on-premise** — máy làm trước (chuẩn hóa, cắt đoạn VAD, diarization, ASR trên CPU, hậu xử lý LLM, phân loại ưu tiên), người sửa và duyệt.

| Phiên bản | Phạm vi | Trạng thái |
|---|---|---|
| **v1.0** | STT + Speaker Diarization, đánh giá ASR Đúng/Sai, lấy mẫu duyệt, export STT/RTTM/CSV | Sprint 0 (M0) hoàn thành |
| **v1.1** | Pha TTS: tuyển chọn tập sạch, chấm MOS 1–5 & A/B, bảng `speakers` toàn cục | Đã chuẩn bị sẵn schema & preview UI |
| **v1.2** | Kết nối Voice-to-Form: vòng dữ liệu liên tục, che PII, snapshot 4 tuần, MLflow | Tài liệu thiết kế trong `v3.docx` |

> **Nguồn chân lý:** `Kiến_trúc_hệ_thống_gán_nhãn_dữ_liệu_giọng_nói_STT_v3.docx` (**ưu tiên cao nhất khi xung đột với `v1.0_spec_plan.md`**).

---

## 1. Công nghệ & Kiến trúc

Hệ thống 3 tầng đóng gói dạng monorepo (Python 3.11+ `uv` workspace + Node/npm):

- **Frontend (`frontend/`)**: React 18, TypeScript, Vite, Ant Design v5, TanStack Query, `wavesurfer.js` v7, React Router v7, `openapi-typescript`. Font có fallback hệ thống 100% offline.
- **Backend API (`backend/`)**: FastAPI, SQLAlchemy 2.0, Alembic, Pydantic v2, Pydantic Settings, PostgreSQL 16 (JSONB), MinIO (S3-compatible, presigned URL hết hạn 15 phút).
- **AI Pipeline (`pipeline/`)**: Celery + Redis tách 2 queue:
  - `cpu`: `normalize`, `vad`, `asr` (int8), `classify`
  - `gpu`: `diarization` (`pyannote community-1` offline), `llm`
- **Thư viện chung (`shared/`)**: package `vn-voice-shared` chứa Pydantic v2 contracts cho adapter pipeline, skeleton bộ chuẩn hóa văn bản tiếng Việt theo luật, hàm `compute_wer` và quy tắc nút **Đúng** v3.

---

## 2. Cấu trúc Monorepo

| Đường dẫn | Vai trò |
|---|---|
| `backend/` | FastAPI (`/health`, stub `/api/v1`), 20 bảng SQLAlchemy v3, Alembic `0001_initial_v3_schema.py` |
| `pipeline/` | Celery worker (`cpu`/`gpu`), 6 adapter interface, `StubPipelineRunner`, guardrail LLM 15%, phân loại màu |
| `shared/` | `vn-voice-shared`: hợp đồng pipeline Pydantic v2 + chuẩn hóa tiếng Việt + WER |
| `frontend/` | React 18 + Ant Design v5 + `wavesurfer.js` v7, 15 màn hình bám mockup v3 + `/guide` + Drawer trợ giúp nhanh |
| `docs/` | Tài liệu incremental, hợp đồng DB/OpenAPI/Adapter, mẫu JSON & lộ trình Compose |
| `configs/` | File mẫu cấu hình model cục bộ (`models.example.yaml`) |
| `infra/` | Điểm neo hạ tầng (chưa tạo `docker-compose.yml`, xem kế hoạch incremental) |
| `design-system/` | Design tokens & `MASTER.md` sinh từ `ui-ux-pro-max` |
| `.agents/memory/` | Bộ nhớ 3 tầng CoALA + ACE (`architecture`, `pitfalls_and_decisions`, `state`) |

---

## 3. Cài đặt & Khởi chạy nhanh (Quick Start)

### Yêu cầu môi trường
- Python `>= 3.11` và [`uv`](https://docs.astral.sh/uv/)
- Node.js `>= 20` và `npm`

### 1. Biến môi trường
Sao chép file mẫu để cấu hình local (**tuyệt đối không commit file `.env`**):

```pwsh
Copy-Item .env.example .env
```

### 2. Python workspace (`shared`, `backend`, `pipeline`)

```pwsh
# Cài đặt toàn bộ workspace
uv sync

# Lint & chạy test
uv run ruff check .
uv run pytest -v

# Chạy FastAPI dev server (http://localhost:8000/health và /docs)
uv run uvicorn voice_api.main:app --reload --app-dir backend/src

# Chạy Celery worker (khi đã bật Redis)
uv run celery -A voice_pipeline.celery_app worker -Q cpu --loglevel=info
uv run celery -A voice_pipeline.celery_app worker -Q gpu --loglevel=info
```

### 3. Frontend (`frontend/`)

```pwsh
cd frontend
npm install

# Sinh TypeScript types từ docs/contracts/openapi.yaml
npm run gen:api

# Chạy dev server (http://localhost:5173)
npm run dev

# Kiểm tra kiểu TypeScript & build production
npm run typecheck
npm run build
```

### Đường dẫn local chính
- API Health: `http://localhost:8000/health`
- API OpenAPI Docs: `http://localhost:8000/docs`
- Web App (bản mẫu Sprint 0): `http://localhost:5173`
- Editor mẫu: `http://localhost:5173/editor/aud_0042`
- **Trung tâm hướng dẫn sử dụng**: `http://localhost:5173/guide` (hoặc nhấn **`Shift+?`** ở bất kỳ màn hình nào để mở Drawer trợ giúp nhanh)

---

## 4. Quy tắc nghiệp vụ cốt lõi

- **Ưu tiên `v3 > v1.0`**: Giữ `transcript_drafts`, `tasks`, `asr_judgements`, 4 cột JSONB tách biệt trên `projects`, `speakers`, `tts_eval_sets`/`tts_ratings` và quy tắc nút **Đúng** v3; giữ bổ sung không xung đột từ v1.0 (`segments.last_editor_id`, `work_ms`, `audit_log.project_id`, `exports.manifest`, `uri_16k` JSONB array cho stereo).
- **100% On-Premise**: Không gọi API ngoài lúc runtime; trọng số model (kể cả gated model như `pyannote community-1`) phải tải sẵn cục bộ.
- **Transcript bất biến & khóa phiên bản**: Không ghi đè dòng cũ trong `transcripts` (chỉ append); gửi `segments.version` cũ trả HTTP **`409`**.
- **RBAC tầng API**: Gọi ngoài quyền trả HTTP **`403`**; cấm tự duyệt (`reviewer_id != last_editor_id`); presigned media URL hết hạn sau 15 phút.
- **Bảo vệ dữ liệu khi chạy lại pipeline**: Cấm chạy lại bước cắt đoạn (`step=vad`) trên file đã có người gán nhãn sửa.
- **Export STT chống rò rỉ**: Chia `train/val/test` bắt buộc theo **`audio_file`** (không chia theo đoạn); mặc định loại tag `"thông tin cá nhân"`.
- **Nút "Đúng" (v3)**: ASR không sai từ nào (bỏ qua dấu câu/chữ hoa). Bản cuối lấy dòng LLM nếu LLM chỉ đổi dấu câu/chữ hoa; ngược lại lấy nguyên dòng ASR.
- **Phím tắt Windows**: Luôn gọi `preventDefault()` và kiểm thử trên Chrome/Edge với **Unikey/EVKey**. Mặc định Tạo đoạn dùng **`Ctrl+Alt+N`** (tránh `Ctrl+Shift+N` mở cửa sổ ẩn danh).

---

## 5. Tài liệu kỹ thuật (`docs/`)

- [Chỉ mục tài liệu & bảng phân giải xung đột `v3 > v1.0`](docs/README.md)
- [Lộ trình phát triển incremental `Inc-0` → `Inc-5`](docs/increments/roadmap.md)
- [Tổng quan kiến trúc, RBAC 4 vai trò & state machine 7 trạng thái](docs/architecture/system-overview.md)
- [Hợp đồng Database Schema (20 bảng PostgreSQL 16)](docs/contracts/database-schema.md)
- [Hợp đồng REST API (OpenAPI 3.1.0)](docs/contracts/openapi.yaml)
- [Hợp đồng Adapter Pipeline 6 bước](docs/contracts/adapter-contract.md) & [JSON mẫu](docs/contracts/sample-pipeline-output.json)
- [Hệ thống thiết kế UI & Accessibility (WCAG 2.2 AA)](docs/design/ui-design-system.md)
- [Kế hoạch Docker Compose incremental (Stage 0 → Stage 3)](docs/infra/docker-compose-plan.md)

---

## 6. Trạng thái hiện tại

- **Đã hoàn thành Sprint 0 (M0)**: bộ nhớ 3 tầng, tài liệu hợp đồng M0, `shared/` + `backend/` + `pipeline/` skeleton (11/11 tests pass, `ruff` sạch), giao diện React/AntD bám mockup v3 kèm tối ưu UX, Drawer trợ giúp nhanh & trang `/guide` (`tsc` và `vite build` pass).
- **Chưa tạo ở Sprint 0 (theo kế hoạch)**: `docker-compose.yml` và GitHub Actions CI — sẽ triển khai incremental từ **Sprint 1** (`postgres` + `minio` + `redis`, Auth JWT/RBAC thật, benchmark ASR CPU int8, tích hợp `wavesurfer.js` v7 với audio stream & peaks thật).
