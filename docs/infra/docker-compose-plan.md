# Kế hoạch triển khai Docker Compose theo hướng Incremental

> **Trạng thái hiện tại (Sprint 0):** Chưa tạo `docker-compose.yml` theo quyết định của đội. Tài liệu này định nghĩa lộ trình đóng gói từng giai đoạn để thêm vào `infra/` khi bắt đầu Sprint 1 trở đi.

## Stage 0 — Hạ tầng dữ liệu tối thiểu (Đầu Sprint 1)
Chỉ bật dịch vụ nền; `backend`, `pipeline`, `frontend` vẫn chạy trực tiếp trên host để debug nhanh.
- `postgres:16-alpine` (volume persistent, healthcheck `pg_isready`, port nội bộ `5432`)
- `minio/minio` (bật **bucket versioning** cho `audio` và `exports`, console `9001`, API `9000`) + init container `minio/mc` tạo bucket tự động
- `redis:7-alpine` (AOF bật nhẹ, port `6379`)

## Stage 1 — CPU Dev Stack (Giữa Sprint 1)
Thêm dịch vụ ứng dụng vào compose mặc định:
- `api`: FastAPI + Alembic upgrade check + hot-reload khi dev
- `worker-cpu`: Celery worker lắng nghe queue `cpu` (`normalize`, `vad`, `asr`, `classify`), mount thư mục `models/` read-only chứa trọng số ASR int8 & Silero VAD đã tải sẵn

## Stage 2 — GPU Profile (Sprint 2–3)
Thêm service dùng **`profiles: ["gpu"]`** để máy dev không có GPU vẫn chạy được stack mặc định:
- `worker-gpu`: Celery worker lắng nghe queue `gpu` (`diarization` `pyannote community-1` offline + `llm`), cấu hình `deploy.resources.reservations.devices` (NVIDIA Container Toolkit)
- Máy dev không có GPU chạy `PIPELINE_MODE=stub` hoặc trỏ endpoint LLM nội bộ

## Stage 3 — Cứng hóa cho Pilot & Go-live (Sprint 4)
- Bật **Sentry DSN** cho `api`, `worker-cpu`, `worker-gpu`, và `frontend`.
- Cron/container backup hằng ngày (`pg_dump` nén, giữ 30 bản) + script kiểm thử khôi phục (`infra/scripts/restore_drill.sh`) bắt buộc chạy thành công ít nhất 1 lần trước go-live.
- Script dọn audio thiếu `consent_ok` theo chính sách lưu giữ của admin.
- *(Tùy chọn v1.1+)* Prometheus + Grafana, PITR, hoặc Kubernetes khi scale nhiều GPU worker.

## Ước tính tài nguyên máy chủ thật
- **Lưu trữ ổ đĩa**: tối thiểu **2–3×** dung lượng audio gốc (gốc + WAV 16 kHz + segment export).
- **CPU**: chốt theo RTF đo được ở benchmark ASR task B5 (mục tiêu: 1 giờ audio xử lý < 1 giờ).
- **GPU**: dùng chung máy GPU nội bộ cho LLM và `pyannote` (nếu bật).
