"""CLI to sync media from server Drop-zone or MinIO incoming bucket.

Examples:
    uv run python -m voice_api.cli.sync_ingest dropzone --project proj_01 --dry-run
    uv run python -m voice_api.cli.sync_ingest minio --project proj_01
"""

from __future__ import annotations

import argparse
import json

from voice_api.core.config import get_settings
from voice_api.db.session import SessionLocal
from voice_api.services.ingest import IngestService
from voice_api.services.storage import MinioStorageService


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync server media into VoiceLabel Studio.")
    sub = parser.add_subparsers(dest="mode", required=True)

    p_dz = sub.add_parser("dropzone", help="Scan server DROPZONE_ROOT/<project_id>/")
    p_dz.add_argument("--project", required=True, help="Target project ID")
    p_dz.add_argument("--subdir", default="", help="Optional relative subdirectory")
    p_dz.add_argument("--dry-run", action="store_true", help="Report counts without DB writes")
    p_dz.add_argument("--no-consent", action="store_true", help="Mark consent_ok=false")

    p_minio = sub.add_parser("minio", help="Scan s3://<incoming>/<project_id>/")
    p_minio.add_argument("--project", required=True, help="Target project ID")
    p_minio.add_argument("--prefix", default="", help="Optional key prefix under project_id/")
    p_minio.add_argument("--dry-run", action="store_true", help="Report counts without DB writes")
    p_minio.add_argument("--no-consent", action="store_true", help="Mark consent_ok=false")

    args = parser.parse_args()
    settings = get_settings()
    storage = MinioStorageService(settings)

    with SessionLocal() as db:
        service = IngestService(db=db, storage=storage, settings=settings)
        if args.mode == "dropzone":
            result = service.sync_dropzone(
                project_id=args.project,
                subdir=args.subdir,
                dry_run=args.dry_run,
                consent_ok=not args.no_consent,
            )
        else:
            result = service.sync_minio_incoming(
                project_id=args.project,
                prefix=args.prefix,
                dry_run=args.dry_run,
                consent_ok=not args.no_consent,
            )

    print(json.dumps(result.model_dump(), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
