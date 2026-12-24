"""Authentication and 4-role API-layer RBAC dependencies (v3 spec)."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from voice_api.core.config import Settings, get_settings
from voice_api.core.security import TokenError, decode_token
from voice_api.db.models import AudioFile, ExportJob, Project, Segment, Task, User, UserProjectRole
from voice_api.db.session import get_db

ADMIN_ROLES = {"super_admin", "admin"}
ALL_PROJECT_ROLES = {"super_admin", "admin", "reviewer", "annotator"}


def _extract_bearer(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip() or None


def _load_active_user(db: Session, user_id: str) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tài khoản không tồn tại hoặc phiên đăng nhập đã hết hiệu lực.",
        )
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tài khoản đã bị khóa. Liên hệ Super admin.",
        )
    return user


def get_current_user(
    authorization: Annotated[str | None, Header()] = None,
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> User:
    token = _extract_bearer(authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Yêu cầu đăng nhập (thiếu Bearer token).",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        payload = decode_token(token, expected_typ="access", settings=settings)
    except TokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    return _load_active_user(db, str(payload["sub"]))


def require_super_admin(
    current_user: User = Depends(get_current_user),  # noqa: B008
) -> User:
    if not current_user.is_super_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Super admin mới có quyền thực hiện thao tác này.",
        )
    return current_user


def get_user_project_roles(db: Session, user: User) -> dict[str, str]:
    rows = (
        db.execute(
            select(UserProjectRole).where(UserProjectRole.user_id == user.id)
        )
        .scalars()
        .all()
    )
    return {r.project_id: r.role for r in rows}


def is_any_project_admin(db: Session, user: User) -> bool:
    if user.is_super_admin:
        return True
    row = (
        db.execute(
            select(UserProjectRole.id)
            .where(UserProjectRole.user_id == user.id, UserProjectRole.role == "admin")
            .limit(1)
        ).scalar_one_or_none()
    )
    return row is not None


def require_any_admin(
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> User:
    if not is_any_project_admin(db, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Admin hoặc Super admin mới có quyền truy cập.",
        )
    return current_user


def resolve_project_role(db: Session, user: User, project_id: str) -> str | None:
    if user.is_super_admin:
        return "super_admin"
    row = (
        db.execute(
            select(UserProjectRole.role).where(
                UserProjectRole.user_id == user.id,
                UserProjectRole.project_id == project_id,
            )
        ).scalar_one_or_none()
    )
    return str(row) if row is not None else None


def require_project_roles(
    db: Session,
    user: User,
    project_id: str,
    allowed: set[str],
) -> str:
    role = resolve_project_role(db, user, project_id)
    if role is None or role not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền truy cập tài nguyên của project này.",
        )
    if db.get(Project, project_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Project not found: {project_id}",
        )
    return role


def require_audio_access(
    db: Session,
    user: User,
    audio_id: str,
    *,
    require_admin: bool = False,
) -> tuple[AudioFile, str]:
    audio = db.get(AudioFile, audio_id)
    if audio is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audio not found: {audio_id}",
        )
    role = resolve_project_role(db, user, audio.project_id)
    if role is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không phải thành viên của project chứa file này.",
        )
    if require_admin and role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Admin project hoặc Super admin mới có quyền thao tác file này.",
        )
    if role in ADMIN_ROLES:
        return audio, role

    # Reviewer & Annotator can access only files assigned to them (via assignee_id or open task).
    if audio.assignee_id == user.id:
        return audio, role
    has_task = (
        db.execute(
            select(Task.id)
            .where(Task.audio_id == audio.id, Task.assignee_id == user.id)
            .limit(1)
        ).scalar_one_or_none()
        is not None
    )
    if not has_task:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn chỉ có quyền truy cập file audio được giao cho mình.",
        )
    return audio, role


def get_assigned_segment_ids(
    db: Session,
    user: User,
    audio: AudioFile,
    role: str,
) -> set[str] | None:
    """Return allowed segment IDs for this user on `audio`, or `None` for full-file access."""
    if role in ADMIN_ROLES:
        return None
    tasks = (
        db.execute(
            select(Task).where(
                Task.audio_id == audio.id,
                Task.assignee_id == user.id,
                Task.type == "annotate",
            )
        )
        .scalars()
        .all()
    )
    if audio.assignee_id == user.id and (
        not tasks or any(not (t.segment_ids or []) for t in tasks)
    ):
        return None
    if any(not (t.segment_ids or []) for t in tasks):
        return None
    allowed: set[str] = set()
    for t in tasks:
        allowed.update(t.segment_ids or [])
    return allowed


def get_user_assigned_audio_ids(
    db: Session,
    user_id: str,
    project_id: str | None = None,
) -> set[str]:
    audio_stmt = select(AudioFile.id).where(AudioFile.assignee_id == user_id)
    task_stmt = select(Task.audio_id).where(
        Task.assignee_id == user_id, Task.type == "annotate"
    )
    if project_id:
        audio_stmt = audio_stmt.where(AudioFile.project_id == project_id)
        task_stmt = task_stmt.where(Task.project_id == project_id)
    ids = set(db.execute(audio_stmt).scalars().all())
    ids.update(db.execute(task_stmt).scalars().all())
    return ids


def require_segment_access(
    db: Session,
    user: User,
    segment_id: str,
) -> tuple[Segment, AudioFile, str]:
    seg = db.get(Segment, segment_id)
    if seg is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Segment not found: {segment_id}",
        )
    audio, role = require_audio_access(db, user, seg.audio_id)
    allowed_seg_ids = get_assigned_segment_ids(db, user, audio, role)
    if allowed_seg_ids is not None and seg.id not in allowed_seg_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn chỉ có quyền thao tác các đoạn được giao cho mình.",
        )
    return seg, audio, role


def require_audio_media_access(
    audio_id: str,
    token: Annotated[str | None, Query()] = None,
    authorization: Annotated[str | None, Header()] = None,
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> User:
    if token:
        try:
            payload = decode_token(token, expected_typ="media", settings=settings)
        except TokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
            ) from exc
        if payload.get("res") != f"audio:{audio_id}":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Media token không khớp file audio yêu cầu.",
            )
        user = _load_active_user(db, str(payload["sub"]))
        require_audio_access(db, user, audio_id)
        return user

    user = get_current_user(authorization=authorization, db=db, settings=settings)
    require_audio_access(db, user, audio_id)
    return user


def require_export_download_access(
    export_id: str,
    token: Annotated[str | None, Query()] = None,
    authorization: Annotated[str | None, Header()] = None,
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> User:
    if token:
        try:
            payload = decode_token(token, expected_typ="media", settings=settings)
        except TokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
            ) from exc
        if payload.get("res") != f"export:{export_id}":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Download token không khớp bản export yêu cầu.",
            )
        user = _load_active_user(db, str(payload["sub"]))
    else:
        user = get_current_user(authorization=authorization, db=db, settings=settings)

    export_row = db.get(ExportJob, export_id)
    if export_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Export not found: {export_id}",
        )
    require_project_roles(db, user, export_row.project_id, ADMIN_ROLES)
    return user
