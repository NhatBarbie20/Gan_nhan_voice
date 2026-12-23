# Kế hoạch triển khai Docker Compose theo hướng Incremental

## Stage 0 — Hạ tầng dữ liệu tối thiểu (**ĐÃ TẠO**: [infra/docker-compose.stage0.yml](../../infra/docker-compose.stage0.yml))
Chỉ bật dịch vụ nền; `backend`, `pipeline`, `frontend` vẫn chạy trực tiếp trên host để debug nhanh.
- `postgres:16-alpine` (volume persistent, healthcheck `pg_isready`, port `5432`)
- `redis:7-alpine` (AOF bật nhẹ, port `6379`)
- `minio/minio:latest` (API `9000`, Console `9001`):
  - Bật sẵn **CORS** qua `MINIO_API_CORS_ALLOW_ORIGIN` (cho phép `GET`, `HEAD`, `PUT` + header `Range` / expose `Content-Range`, `Accept-Ranges` để stream & tua **HTTP 206 Partial Content**).
  - Tách **`MINIO_INTERNAL_ENDPOINT`** (container/worker gọi `http://minio:9000`) và **`MINIO_PUBLIC_ENDPOINT`** (dùng riêng ký Presigned URL SigV4 cho trình duyệt).
  - Cấu hình sẵn **Webhook** `MINIO_NOTIFY_WEBHOOK_*` cho bucket `incoming` (bật khi `ENABLE_MINIO_WEBHOOK=true`).
- `minio-init` (`minio/mc:latest` chạy `infra/minio/init-minio.sh`): tạo 3 bucket `incoming`, `audio`, `exports`, bật **versioning** cho `audio` & `exports`, và đăng ký event `put` nếu bật webhook.

### Lệnh chạy & kiểm chứng Stage 0
```pwsh
docker compose -f infra/docker-compose.stage0.yml --env-file .env up -d

# Kiểm tra HEAD + HTTP 206 Range + CORS trên một object trong bucket audio:
curl -I -H "Origin: http://localhost:5173" "<PRESIGNED_GET_URL>"
curl -sS -o /dev/null -D - -H "Origin: http://localhost:5173" -H "Range: bytes=0-1023" "<PRESIGNED_GET_URL>"
# Kỳ vọng: HTTP/1.1 206 Partial Content, Accept-Ranges: bytes, Content-Range: bytes 0-1023/...
```

## Stage 1 — CPU Dev Stack (Giữa Sprint 1)
Thêm dịch vụ ứng dụng vào compose mặc định:
- `api`: FastAPI + Alembic upgrade check + hot-reload khi dev; mount thư mục Drop-zone `${DROPZONE_ROOT}:/data/incoming:ro`
- `worker-cpu`: Celery worker lắng nghe queue `cpu` (`normalize`, `vad`, `asr`, `classify`), mount `models/` và Drop-zone `:ro`

## Stage 2 — GPU Profile (Sprint 2–3)
Thêm service dùng **`profiles: ["gpu"]`** để máy dev không có GPU vẫn chạy được stack mặc định:
- `worker-gpu`: Celery worker lắng nghe queue `gpu` (`diarization` `pyannote community-1` offline + `llm`), cấu hình `deploy.resources.reservations.devices` (NVIDIA Container Toolkit)
- Máy dev không có GPU chạy `PIPELINE_MODE=stub` hoặc trỏ endpoint LLM nội bộ

## Stage 3 — Cứng hóa cho Pilot & Go-live (Sprint 4)
- *(Tùy chọn)* Đặt **NGINX** reverse proxy trước MinIO (`/media/*`) nếu không muốn mở port `9000` ra mạng người gán nhãn (xem hướng dẫn tham khảo từ Label Studio).
- Bật **Sentry DSN** cho `api`, `worker-cpu`, `worker-gpu`, và `frontend`.
- Cron/container backup hằng ngày (`pg_dump` nén, giữ 30 bản) + script kiểm thử khôi phục (`infra/scripts/restore_drill.sh`) bắt buộc chạy thành công ít nhất 1 lần trước go-live.
- Script dọn audio thiếu `consent_ok` theo chính sách lưu giữ của admin.
