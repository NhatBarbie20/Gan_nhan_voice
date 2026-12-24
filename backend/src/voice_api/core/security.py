"""Argon2 password hashing and typed JWT helpers (access, refresh, signed media/export)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from voice_api.core.config import Settings

_hasher = PasswordHasher()


class TokenError(ValueError):
    """Raised when a JWT is missing, malformed, expired, or has an unexpected `typ`."""


def hash_password(plain: str) -> str:
    return _hasher.hash(plain)


def verify_password(plain: str, hashed: str) -> bool:
    if not plain or not hashed:
        return False
    try:
        return _hasher.verify(hashed, plain)
    except (VerifyMismatchError, InvalidHashError, VerificationError):
        return False


def _now_utc() -> datetime:
    return datetime.now(UTC)


def create_access_token(user_id: str, is_super_admin: bool, settings: Settings) -> str:
    now = _now_utc()
    exp = now + timedelta(minutes=settings.jwt_access_ttl_minutes)
    payload: dict[str, Any] = {
        "sub": user_id,
        "sa": bool(is_super_admin),
        "typ": "access",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def create_refresh_token(user_id: str, settings: Settings) -> str:
    now = _now_utc()
    exp = now + timedelta(days=settings.jwt_refresh_ttl_days)
    payload: dict[str, Any] = {
        "sub": user_id,
        "typ": "refresh",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def create_resource_token(
    user_id: str,
    resource: str,
    settings: Settings,
    ttl_seconds: int | None = None,
) -> str:
    now = _now_utc()
    ttl = ttl_seconds if ttl_seconds is not None else settings.presigned_url_ttl_seconds
    exp = now + timedelta(seconds=ttl)
    payload: dict[str, Any] = {
        "sub": user_id,
        "res": resource,
        "typ": "media",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def decode_token(token: str, expected_typ: str, settings: Settings) -> dict[str, Any]:
    try:
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"])
    except jwt.ExpiredSignatureError as exc:
        raise TokenError("Token đã hết hạn.") from exc
    except jwt.PyJWTError as exc:
        raise TokenError("Token không hợp lệ.") from exc

    if payload.get("typ") != expected_typ or not payload.get("sub"):
        raise TokenError("Loại token không khớp.")
    return payload
