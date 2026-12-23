"""Dual-endpoint MinIO / S3 storage client with fast-fail reachability probing.

Uses MINIO_INTERNAL_ENDPOINT for server/worker traffic and MINIO_PUBLIC_ENDPOINT
strictly for signing browser-facing SigV4 presigned URLs (so the Host signature matches).
"""

from __future__ import annotations

import socket
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import boto3
from botocore.client import Config

from voice_api.core.config import Settings, get_settings

# Cache TCP reachability checks per endpoint so offline MinIO never stalls requests for 30s+.
_REACHABILITY_CACHE: dict[str, tuple[float, bool]] = {}


class MinioStorageService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._internal_client: Any | None = None
        self._public_client: Any | None = None

    def _build_client(self, endpoint_url: str) -> Any:
        return boto3.client(
            "s3",
            endpoint_url=endpoint_url,
            aws_access_key_id=self.settings.minio_access_key,
            aws_secret_access_key=self.settings.minio_secret_key,
            region_name=self.settings.minio_region,
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
                connect_timeout=1.0,
                read_timeout=10.0,
                retries={"max_attempts": 1},
            ),
        )

    def is_reachable(self, ttl_s: float = 30.0) -> bool:
        endpoint = self.settings.minio_internal_endpoint
        now = time.monotonic()
        cached = _REACHABILITY_CACHE.get(endpoint)
        if cached is not None and (now - cached[0]) < ttl_s:
            return cached[1]

        parsed = urlparse(endpoint)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        reachable = False
        try:
            with socket.create_connection((host, port), timeout=0.25):
                reachable = True
        except OSError:
            reachable = False
        _REACHABILITY_CACHE[endpoint] = (now, reachable)
        return reachable

    @property
    def internal_client(self) -> Any:
        if self._internal_client is None:
            self._internal_client = self._build_client(self.settings.minio_internal_endpoint)
        return self._internal_client

    @property
    def public_client(self) -> Any:
        if self._public_client is None:
            self._public_client = self._build_client(self.settings.minio_public_endpoint)
        return self._public_client

    def list_objects(self, bucket: str, prefix: str = "") -> list[dict[str, Any]]:
        paginator = self.internal_client.get_paginator("list_objects_v2")
        items: list[dict[str, Any]] = []
        for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
            for obj in page.get("Contents", []):
                items.append(
                    {
                        "key": str(obj.get("Key", "")),
                        "size": int(obj.get("Size", 0)),
                        "etag": str(obj.get("ETag", "")).strip('"'),
                    }
                )
        return items

    def generate_presigned_get(self, bucket: str, key: str, ttl_s: int | None = None) -> str:
        expires = ttl_s if ttl_s is not None else self.settings.presigned_url_ttl_seconds
        return str(
            self.public_client.generate_presigned_url(
                ClientMethod="get_object",
                Params={"Bucket": bucket, "Key": key},
                ExpiresIn=expires,
            )
        )

    def generate_presigned_put(self, bucket: str, key: str, ttl_s: int | None = None) -> str:
        expires = ttl_s if ttl_s is not None else self.settings.presigned_url_ttl_seconds
        return str(
            self.public_client.generate_presigned_url(
                ClientMethod="put_object",
                Params={"Bucket": bucket, "Key": key},
                ExpiresIn=expires,
            )
        )

    def upload_file(self, local_path: str | Path, bucket: str, key: str) -> str:
        if not self.is_reachable():
            raise ConnectionError(
                f"MinIO endpoint unreachable (fast-fail): {self.settings.minio_internal_endpoint}"
            )
        self.internal_client.upload_file(str(local_path), bucket, key)
        return f"s3://{bucket}/{key}"

    def delete_prefix(self, bucket: str, prefix: str) -> int:
        if not prefix or not self.is_reachable():
            return 0
        objs = self.list_objects(bucket=bucket, prefix=prefix)
        keys = [o["key"] for o in objs if o.get("key")]
        if not keys:
            return 0
        deleted = 0
        for i in range(0, len(keys), 1000):
            batch = keys[i : i + 1000]
            self.internal_client.delete_objects(
                Bucket=bucket,
                Delete={"Objects": [{"Key": k} for k in batch], "Quiet": True},
            )
            deleted += len(batch)
        return deleted


def get_storage_service() -> MinioStorageService:
    return MinioStorageService(get_settings())
