#!/bin/sh
set -eu

MINIO_INTERNAL_ENDPOINT="${MINIO_INTERNAL_ENDPOINT:-http://minio:9000}"
MINIO_ACCESS_KEY="${MINIO_ACCESS_KEY:-minioadmin}"
MINIO_SECRET_KEY="${MINIO_SECRET_KEY:-minioadmin}"
BUCKET_INCOMING="${MINIO_BUCKET_INCOMING:-incoming}"
BUCKET_AUDIO="${MINIO_BUCKET_AUDIO:-audio}"
BUCKET_EXPORTS="${MINIO_BUCKET_EXPORTS:-exports}"
ENABLE_WEBHOOK="${ENABLE_MINIO_WEBHOOK:-false}"

echo "[minio-init] Waiting for MinIO at ${MINIO_INTERNAL_ENDPOINT}..."
until mc alias set local "${MINIO_INTERNAL_ENDPOINT}" "${MINIO_ACCESS_KEY}" "${MINIO_SECRET_KEY}" >/dev/null 2>&1; do
  sleep 2
done

echo "[minio-init] Ensuring buckets exist: ${BUCKET_INCOMING}, ${BUCKET_AUDIO}, ${BUCKET_EXPORTS}"
mc mb --ignore-existing "local/${BUCKET_INCOMING}"
mc mb --ignore-existing "local/${BUCKET_AUDIO}"
mc mb --ignore-existing "local/${BUCKET_EXPORTS}"

echo "[minio-init] Enabling versioning on ${BUCKET_AUDIO} and ${BUCKET_EXPORTS}"
mc version enable "local/${BUCKET_AUDIO}"
mc version enable "local/${BUCKET_EXPORTS}"

echo "[minio-init] CORS & HTTP 206 byte-range streaming active via MINIO_API_CORS_ALLOW_ORIGIN=${MINIO_API_CORS_ALLOW_ORIGIN:-http://localhost:5173}"
echo "[minio-init] Note: Reference CORS policy stored at infra/minio/cors.json for S3/reverse-proxy parity."

if [ "${ENABLE_WEBHOOK}" = "true" ] || [ "${ENABLE_WEBHOOK}" = "on" ]; then
  echo "[minio-init] Registering webhook notification on local/${BUCKET_INCOMING} (event: put)"
  mc event add "local/${BUCKET_INCOMING}" arn:minio:sqs::VOICELABEL:webhook --event put --ignore-existing
else
  echo "[minio-init] Webhook registration skipped (ENABLE_MINIO_WEBHOOK=${ENABLE_WEBHOOK})"
fi

echo "[minio-init] Initialization completed."
