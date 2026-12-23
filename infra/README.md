# Infrastructure (`infra/`)

- **Stage 0 (đã tạo):** [docker-compose.stage0.yml](docker-compose.stage0.yml) — `postgres:16`, `redis:7`, `minio` (CORS + `HEAD` + `HTTP 206 Range` + Webhook tùy chọn) và `minio-init` ([init-minio.sh](minio/init-minio.sh), [cors.json](minio/cors.json)).
- **Lộ trình Stage 1 → Stage 3:** xem [docs/infra/docker-compose-plan.md](../docs/infra/docker-compose-plan.md).

```pwsh
# Khởi chạy hạ tầng Stage 0
docker compose -f infra/docker-compose.stage0.yml --env-file .env up -d
```
