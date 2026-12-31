"""Authentication, user management, project membership, file assignment, and personal queue."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from voice_api.api.deps import (
    ADMIN_ROLES,
    get_current_user,
    get_user_assigned_audio_ids,
    get_user_project_roles,
    require_any_admin,
    require_audio_access,
    require_project_roles,
    require_super_admin,
    resolve_project_role,
)
from voice_api.core.config import Settings, get_settings
from voice_api.core.security import (
    TokenError,
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from voice_api.db.base import ensure_utc, generate_id
from voice_api.db.models import (
    AudioFile,
    AuditLog,
    Project,
    Segment,
    Task,
    User,
    UserProjectRole,
)
from voice_api.db.session import get_db
from voice_api.services.ingest import (
    AudioFileDetailResponse,
    IngestService,
    _chunked,
    classify_audio_segments_done,
)
from voice_api.services.storage import MinioStorageService, get_storage_service
from voice_api.services.workspace import (
    AuditLogEntry,
    UserProjectMembershipSummary,
    UserSummary,
)

router = APIRouter(tags=["auth"])

ProjectRoleLiteral = Literal["admin", "reviewer", "annotator"]


class LoginRequest(BaseModel):
    email: str = Field(min_length=3)
    password: str = Field(min_length=1)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=1)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=6)


class ProjectMembershipSummary(BaseModel):
    id: str
    name: str
    role: str


class MeResponse(BaseModel):
    id: str
    email: str
    full_name: str
    is_super_admin: bool
    active: bool
    project_roles: dict[str, str] = Field(default_factory=dict)
    projects: list[ProjectMembershipSummary] = Field(default_factory=list)


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in_s: int
    user: MeResponse


class UserProjectAssignInitialItem(BaseModel):
    project_id: str = Field(min_length=1)
    role: ProjectRoleLiteral = "annotator"


class UserProjectAssignmentItem(BaseModel):
    project_id: str = Field(min_length=1)
    role: ProjectRoleLiteral | None = None


class UserProjectsUpdateRequest(BaseModel):
    assignments: list[UserProjectAssignmentItem] = Field(default_factory=list)


class UserCreateRequest(BaseModel):
    email: str = Field(min_length=3)
    full_name: str = ""
    password: str = Field(min_length=6)
    is_super_admin: bool = False
    active: bool = True
    project_roles: list[UserProjectAssignInitialItem] = Field(default_factory=list)


class UserUpdateRequest(BaseModel):
    full_name: str | None = None
    password: str | None = Field(default=None, min_length=6)
    is_super_admin: bool | None = None
    active: bool | None = None


class ProjectCreateRequest(BaseModel):
    id: str | None = None
    name: str = Field(min_length=1, max_length=255)
    description: str = ""
    purposes: list[str] = Field(default_factory=lambda: ["stt", "diar"])


class ProjectMemberResponse(BaseModel):
    user_id: str
    email: str
    full_name: str
    role: str
    is_super_admin: bool
    active: bool
    assigned_files_count: int = 0
    assigned_segments_count: int = 0
    done_segments_count: int = 0
    remaining_segments_count: int = 0


class ProjectMemberAddRequest(BaseModel):
    user_id: str = Field(min_length=1)
    role: ProjectRoleLiteral = "annotator"


class AssignAudioRequest(BaseModel):
    assignee_id: str | None = None
    due_at: datetime | None = None


class BatchAssignSplitRequest(BaseModel):
    audio_ids: list[str] = Field(min_length=1)
    assignee_ids: list[str] = Field(default_factory=list)
    mode: Literal["rebalance", "replace"] = "rebalance"
    due_at: datetime | None = None


class AssigneeSplitSummary(BaseModel):
    assignee_id: str
    assignee_name: str
    segment_count: int
    done_segment_count: int = 0
    remaining_segment_count: int = 0
    file_count: int


class BatchAssignSplitResponse(BaseModel):
    project_id: str
    updated_audio_count: int
    total_segments: int
    remaining_segments: int = 0
    preserved_done_segments: int = 0
    moved_segments: int = 0
    per_assignee: list[AssigneeSplitSummary] = Field(default_factory=list)
    files: list[AudioFileDetailResponse] = Field(default_factory=list)


class BatchAssignSegmentsRequest(BaseModel):
    segment_ids: list[str] = Field(min_length=1)
    assignee_ids: list[str] = Field(default_factory=list)
    due_at: datetime | None = None


class BatchAssignSegmentsResponse(BaseModel):
    project_id: str
    requested_count: int
    assigned_count: int
    unassigned_count: int = 0
    skipped_done_segments: int = 0
    updated_audio_ids: list[str] = Field(default_factory=list)
    per_assignee: list[AssigneeSplitSummary] = Field(default_factory=list)


def _build_me_response(db: Session, user: User) -> MeResponse:
    roles_map = get_user_project_roles(db, user)
    if user.is_super_admin:
        all_projects = (
            db.execute(select(Project).order_by(Project.created_at.asc())).scalars().all()
        )
        projects = [
            ProjectMembershipSummary(id=p.id, name=p.name, role="super_admin")
            for p in all_projects
        ]
    elif roles_map:
        proj_rows = (
            db.execute(
                select(Project)
                .where(Project.id.in_(list(roles_map.keys())))
                .order_by(Project.created_at.asc())
            )
            .scalars()
            .all()
        )
        projects = [
            ProjectMembershipSummary(id=p.id, name=p.name, role=roles_map[p.id])
            for p in proj_rows
        ]
    else:
        projects = []

    return MeResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        is_super_admin=user.is_super_admin,
        active=user.active,
        project_roles=roles_map,
        projects=projects,
    )


def _issue_tokens(db: Session, user: User, settings: Settings) -> TokenResponse:
    return TokenResponse(
        access_token=create_access_token(user.id, user.is_super_admin, settings),
        refresh_token=create_refresh_token(user.id, settings),
        token_type="bearer",
        expires_in_s=settings.jwt_access_ttl_minutes * 60,
        user=_build_me_response(db, user),
    )


def _slugify_project_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    base = slug[:32] if slug else "proj"
    return f"{base}_{generate_id()[:6]}"


def _load_users_memberships(
    db: Session,
    user_ids: list[str],
    allowed_project_ids: set[str] | None = None,
) -> dict[str, list[UserProjectMembershipSummary]]:
    result: dict[str, list[UserProjectMembershipSummary]] = {uid: [] for uid in user_ids}
    if not user_ids:
        return result
    if allowed_project_ids is not None and not allowed_project_ids:
        return result

    stmt = (
        select(UserProjectRole, Project)
        .join(Project, Project.id == UserProjectRole.project_id)
        .where(UserProjectRole.user_id.in_(user_ids))
        .order_by(Project.created_at.asc(), Project.name.asc())
    )
    if allowed_project_ids is not None:
        stmt = stmt.where(UserProjectRole.project_id.in_(list(allowed_project_ids)))
    for upr, proj in db.execute(stmt).all():
        result.setdefault(upr.user_id, []).append(
            UserProjectMembershipSummary(
                project_id=proj.id,
                project_name=proj.name,
                role=upr.role,
            )
        )
    return result


def _actor_admin_project_scope(db: Session, actor: User) -> set[str] | None:
    if actor.is_super_admin:
        return None
    rows = (
        db.execute(
            select(UserProjectRole.project_id).where(
                UserProjectRole.user_id == actor.id,
                UserProjectRole.role == "admin",
            )
        )
        .scalars()
        .all()
    )
    return set(rows)


def _to_user_summary(
    u: User,
    memberships: list[UserProjectMembershipSummary] | None = None,
) -> UserSummary:
    return UserSummary(
        id=u.id,
        email=u.email,
        full_name=u.full_name,
        is_super_admin=u.is_super_admin,
        active=u.active,
        created_at=ensure_utc(u.created_at),
        memberships=memberships or [],
    )


@router.post("/auth/login", response_model=TokenResponse, summary="Đăng nhập email/mật khẩu")
def login(
    body: LoginRequest,
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TokenResponse:
    email = body.email.strip().lower()
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email hoặc mật khẩu không đúng.",
        )
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tài khoản đã bị khóa. Liên hệ Super admin.",
        )
    db.add(
        AuditLog(
            user_id=user.id,
            entity="user",
            entity_id=user.id,
            action="login",
            after={"email": user.email},
        )
    )
    db.commit()
    return _issue_tokens(db, user, settings)


@router.post("/auth/refresh", response_model=TokenResponse, summary="Làm mới access token")
def refresh_token(
    body: RefreshRequest,
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TokenResponse:
    try:
        payload = decode_token(body.refresh_token, expected_typ="refresh", settings=settings)
    except TokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
        ) from exc

    user = db.get(User, str(payload["sub"]))
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tài khoản không tồn tại.",
        )
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tài khoản đã bị khóa.",
        )
    return _issue_tokens(db, user, settings)


@router.get("/auth/me", response_model=MeResponse, summary="Thông tin tài khoản hiện tại")
def get_me(
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> MeResponse:
    return _build_me_response(db, current_user)


@router.post("/auth/change-password", summary="Đổi mật khẩu tài khoản hiện tại (tùy chọn)")
def change_password(
    body: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> dict[str, Any]:
    if not verify_password(body.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Mật khẩu hiện tại không đúng.",
        )
    current_user.password_hash = hash_password(body.new_password)
    current_user.must_change_password = False
    db.add(
        AuditLog(
            user_id=current_user.id,
            entity="user",
            entity_id=current_user.id,
            action="change_password",
        )
    )
    db.commit()
    return {"ok": True}


@router.get(
    "/users",
    response_model=list[UserSummary],
    summary="Danh sách tài khoản kèm vai trò ở từng project (Super admin / Admin project)",
)
def list_users(
    actor: User = Depends(require_any_admin),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> list[UserSummary]:
    rows = db.execute(select(User).order_by(User.created_at.desc())).scalars().all()
    scope = _actor_admin_project_scope(db, actor)
    memberships_map = _load_users_memberships(db, [u.id for u in rows], allowed_project_ids=scope)
    return [_to_user_summary(u, memberships_map.get(u.id, [])) for u in rows]


@router.post(
    "/users",
    response_model=UserSummary,
    status_code=status.HTTP_201_CREATED,
    summary="Tạo tài khoản mới kèm tùy chọn phân vào nhiều project (Super admin)",
)
def create_user(
    body: UserCreateRequest,
    actor: User = Depends(require_super_admin),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> UserSummary:
    email = body.email.strip().lower()
    if db.execute(select(User).where(User.email == email)).scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Email đã tồn tại: {email}",
        )

    dedup_roles: dict[str, ProjectRoleLiteral] = {}
    if not body.is_super_admin:
        for item in body.project_roles:
            dedup_roles[item.project_id] = item.role
    if dedup_roles:
        existing_projs = {
            p.id
            for p in db.execute(select(Project).where(Project.id.in_(list(dedup_roles.keys()))))
            .scalars()
            .all()
        }
        missing = [pid for pid in dedup_roles if pid not in existing_projs]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project không tồn tại: {', '.join(missing)}",
            )

    user = User(
        email=email,
        full_name=(body.full_name or email.split("@", 1)[0]).strip(),
        password_hash=hash_password(body.password),
        is_super_admin=body.is_super_admin,
        active=body.active,
        must_change_password=False,
    )
    db.add(user)
    db.flush()
    db.add(
        AuditLog(
            user_id=actor.id,
            entity="user",
            entity_id=user.id,
            action="create",
            after={
                "email": user.email,
                "is_super_admin": user.is_super_admin,
                "project_roles": dedup_roles,
            },
        )
    )
    for proj_id, proj_role in dedup_roles.items():
        db.add(UserProjectRole(user_id=user.id, project_id=proj_id, role=proj_role))
        db.add(
            AuditLog(
                user_id=actor.id,
                project_id=proj_id,
                entity="project_member",
                entity_id=user.id,
                action="member_add",
                after={"email": user.email, "role": proj_role},
            )
        )
    db.commit()
    memberships = _load_users_memberships(db, [user.id]).get(user.id, [])
    return _to_user_summary(user, memberships)


@router.patch(
    "/users/{user_id}",
    response_model=UserSummary,
    summary="Cập nhật / khóa / đặt lại mật khẩu tài khoản (Super admin)",
)
def update_user(
    user_id: str,
    body: UserUpdateRequest,
    actor: User = Depends(require_super_admin),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> UserSummary:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy user.")
    if user.id == actor.id and (body.active is False or body.is_super_admin is False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Không thể tự khóa hoặc gỡ quyền Super admin của chính mình.",
        )

    before = {"full_name": user.full_name, "active": user.active, "sa": user.is_super_admin}
    if body.full_name is not None:
        user.full_name = body.full_name.strip()
    if body.active is not None:
        user.active = body.active
    if body.is_super_admin is not None:
        user.is_super_admin = body.is_super_admin
    if body.password is not None:
        user.password_hash = hash_password(body.password)
        user.must_change_password = False

    db.add(
        AuditLog(
            user_id=actor.id,
            entity="user",
            entity_id=user.id,
            action="update",
            before=before,
            after={
                "full_name": user.full_name,
                "active": user.active,
                "sa": user.is_super_admin,
                "password_reset": body.password is not None,
            },
        )
    )
    db.commit()
    memberships = _load_users_memberships(db, [user.id]).get(user.id, [])
    return _to_user_summary(user, memberships)


@router.put(
    "/users/{user_id}/projects",
    response_model=UserSummary,
    summary="Phân hoặc cập nhật hàng loạt Project & vai trò cho một tài khoản",
)
def update_user_projects(
    user_id: str,
    body: UserProjectsUpdateRequest,
    actor: User = Depends(require_any_admin),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> UserSummary:
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy user.")

    dedup: dict[str, ProjectRoleLiteral | None] = {}
    for item in body.assignments:
        dedup[item.project_id] = item.role

    for proj_id, desired_role in dedup.items():
        actor_role = require_project_roles(db, actor, proj_id, ADMIN_ROLES)
        existing = (
            db.execute(
                select(UserProjectRole).where(
                    UserProjectRole.user_id == target.id,
                    UserProjectRole.project_id == proj_id,
                )
            ).scalar_one_or_none()
        )
        if actor_role != "super_admin":
            if desired_role == "admin":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Chỉ Super admin mới có quyền gán vai trò Admin project.",
                )
            if existing is not None and existing.role == "admin":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Chỉ Super admin mới có quyền thay đổi hoặc gỡ Admin project.",
                )

        if desired_role is None:
            if existing is not None:
                db.delete(existing)
                db.add(
                    AuditLog(
                        user_id=actor.id,
                        project_id=proj_id,
                        entity="project_member",
                        entity_id=target.id,
                        action="member_remove",
                        before={"email": target.email, "role": existing.role},
                    )
                )
        elif existing is None:
            db.add(UserProjectRole(user_id=target.id, project_id=proj_id, role=desired_role))
            db.add(
                AuditLog(
                    user_id=actor.id,
                    project_id=proj_id,
                    entity="project_member",
                    entity_id=target.id,
                    action="member_add",
                    after={"email": target.email, "role": desired_role},
                )
            )
        elif existing.role != desired_role:
            before_role = existing.role
            existing.role = desired_role
            db.add(
                AuditLog(
                    user_id=actor.id,
                    project_id=proj_id,
                    entity="project_member",
                    entity_id=target.id,
                    action="member_role_update",
                    before={"email": target.email, "role": before_role},
                    after={"email": target.email, "role": desired_role},
                )
            )

    db.commit()
    scope = _actor_admin_project_scope(db, actor)
    memberships = _load_users_memberships(db, [target.id], allowed_project_ids=scope).get(
        target.id, []
    )
    return _to_user_summary(target, memberships)


@router.post(
    "/projects",
    status_code=status.HTTP_201_CREATED,
    summary="Tạo project mới (Super admin / Admin)",
)
def create_project(
    body: ProjectCreateRequest,
    actor: User = Depends(require_any_admin),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> dict[str, Any]:
    proj_id = (body.id or "").strip() or _slugify_project_id(body.name)
    if db.get(Project, proj_id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Project ID đã tồn tại: {proj_id}",
        )
    project = Project(
        id=proj_id,
        name=body.name.strip(),
        description=body.description.strip(),
        purposes=body.purposes or ["stt", "diar"],
        label_schema={
            "roles": ["Bác sĩ", "Bệnh nhân", "Người nhà"],
            "tags": [
                "nhiễu nền",
                "nói chồng",
                "không nghe rõ",
                "có nhạc",
                "không dùng TTS",
                "thông tin cá nhân",
            ],
        },
        cut_params={
            "min_silence_ms": 300,
            "min_speech_s": 3,
            "max_speech_s": 15,
            "hard_max_s": 20,
            "pad_ms": 150,
            "threshold": 0.5,
            "neg_threshold": 0.35,
            "min_speech_ms": 250,
            "channel_mode": "auto",
        },
        review_sampling={"red": 100, "yellow": 30, "green": 10, "reject_threshold": 20},
        model_config={"diarization_enabled": True},
    )
    db.add(project)
    db.flush()
    if not actor.is_super_admin:
        db.add(UserProjectRole(user_id=actor.id, project_id=project.id, role="admin"))
    db.add(
        AuditLog(
            user_id=actor.id,
            project_id=project.id,
            entity="project",
            entity_id=project.id,
            action="create",
            after={"name": project.name, "purposes": project.purposes},
        )
    )
    db.commit()
    return {
        "id": project.id,
        "name": project.name,
        "purposes": project.purposes,
        "label_schema": project.label_schema,
        "cut_params": project.cut_params,
        "review_sampling": project.review_sampling,
        "model_config": project.model_config,
        "guideline_url": project.guideline_url,
    }


@router.get(
    "/projects/{project_id}/members",
    response_model=list[ProjectMemberResponse],
    summary="Danh sách thành viên và vai trò của project",
)
def list_members(
    project_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> list[ProjectMemberResponse]:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    rows = (
        db.execute(
            select(UserProjectRole, User)
            .join(User, User.id == UserProjectRole.user_id)
            .where(UserProjectRole.project_id == project_id)
            .order_by(User.email.asc())
        ).all()
    )
    audios_in_proj = (
        db.execute(select(AudioFile).where(AudioFile.project_id == project_id)).scalars().all()
    )
    audio_ids = [a.id for a in audios_in_proj]
    segs_by_audio, done_seg_ids = classify_audio_segments_done(db, audio_ids)
    tasks_in_proj = (
        db.execute(
            select(Task).where(Task.project_id == project_id, Task.type == "annotate")
        )
        .scalars()
        .all()
    )
    tasks_by_audio: dict[str, list[Task]] = {aid: [] for aid in audio_ids}
    assigned_by_user: dict[str, set[str]] = {}
    seg_owner: dict[str, str] = {}
    for t in tasks_in_proj:
        tasks_by_audio.setdefault(t.audio_id, []).append(t)
        if t.state != "done":
            assigned_by_user.setdefault(t.assignee_id, set()).add(t.audio_id)
        t_sids = list(t.segment_ids or [])
        if t_sids:
            for sid in t_sids:
                seg_owner[sid] = t.assignee_id
        else:
            for s in segs_by_audio.get(t.audio_id, []):
                seg_owner.setdefault(s.id, t.assignee_id)
    for a in audios_in_proj:
        if a.assignee_id:
            assigned_by_user.setdefault(a.assignee_id, set()).add(a.id)
            if not tasks_by_audio.get(a.id):
                for s in segs_by_audio.get(a.id, []):
                    seg_owner.setdefault(s.id, a.assignee_id)

    seg_total_by_user: dict[str, int] = {}
    seg_done_by_user: dict[str, int] = {}
    for sid, uid in seg_owner.items():
        seg_total_by_user[uid] = seg_total_by_user.get(uid, 0) + 1
        if sid in done_seg_ids:
            seg_done_by_user[uid] = seg_done_by_user.get(uid, 0) + 1

    return [
        ProjectMemberResponse(
            user_id=user.id,
            email=user.email,
            full_name=user.full_name,
            role=upr.role,
            is_super_admin=user.is_super_admin,
            active=user.active,
            assigned_files_count=len(assigned_by_user.get(user.id, set())),
            assigned_segments_count=seg_total_by_user.get(user.id, 0),
            done_segments_count=seg_done_by_user.get(user.id, 0),
            remaining_segments_count=max(
                0, seg_total_by_user.get(user.id, 0) - seg_done_by_user.get(user.id, 0)
            ),
        )
        for upr, user in rows
    ]


@router.post(
    "/projects/{project_id}/members",
    response_model=ProjectMemberResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Thêm hoặc cập nhật vai trò thành viên project",
)
def add_member(
    project_id: str,
    body: ProjectMemberAddRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> ProjectMemberResponse:
    actor_role = require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    target = db.get(User, body.user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy user.")

    existing = (
        db.execute(
            select(UserProjectRole).where(
                UserProjectRole.project_id == project_id,
                UserProjectRole.user_id == body.user_id,
            )
        ).scalar_one_or_none()
    )
    if actor_role != "super_admin":
        if body.role == "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Chỉ Super admin mới có quyền gán vai trò Admin project.",
            )
        if existing is not None and existing.role == "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Chỉ Super admin mới có quyền thay đổi vai trò của Admin project.",
            )

    if existing is None:
        existing = UserProjectRole(user_id=body.user_id, project_id=project_id, role=body.role)
        db.add(existing)
        action = "member_add"
    else:
        existing.role = body.role
        action = "member_role_update"

    db.add(
        AuditLog(
            user_id=current_user.id,
            project_id=project_id,
            entity="project_member",
            entity_id=body.user_id,
            action=action,
            after={"email": target.email, "role": body.role},
        )
    )
    db.commit()
    assigned_count = int(
        db.execute(
            select(func.count(AudioFile.id)).where(
                AudioFile.project_id == project_id, AudioFile.assignee_id == target.id
            )
        ).scalar_one()
        or 0
    )
    return ProjectMemberResponse(
        user_id=target.id,
        email=target.email,
        full_name=target.full_name,
        role=existing.role,
        is_super_admin=target.is_super_admin,
        active=target.active,
        assigned_files_count=assigned_count,
    )


@router.delete(
    "/projects/{project_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Gỡ thành viên khỏi project",
)
def remove_member(
    project_id: str,
    user_id: str,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> None:
    actor_role = require_project_roles(db, current_user, project_id, ADMIN_ROLES)
    existing = (
        db.execute(
            select(UserProjectRole).where(
                UserProjectRole.project_id == project_id,
                UserProjectRole.user_id == user_id,
            )
        ).scalar_one_or_none()
    )
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Thành viên không thuộc project này.",
        )
    if actor_role != "super_admin" and existing.role == "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Super admin mới có quyền gỡ Admin khỏi project.",
        )
    db.delete(existing)
    db.add(
        AuditLog(
            user_id=current_user.id,
            project_id=project_id,
            entity="project_member",
            entity_id=user_id,
            action="member_remove",
            before={"role": existing.role},
        )
    )
    db.commit()


@router.post(
    "/audio/{audio_id}:assign",
    response_model=AudioFileDetailResponse,
    summary="Giao (hoặc hủy giao) file audio cho thành viên project",
)
def assign_audio(
    audio_id: str,
    body: AssignAudioRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AudioFileDetailResponse:
    audio, _role = require_audio_access(db, current_user, audio_id, require_admin=True)
    before_assignee = audio.assignee_id

    if body.assignee_id:
        target = db.get(User, body.assignee_id)
        if target is None or not target.active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Người được giao không tồn tại hoặc đã bị khóa.",
            )
        target_role = resolve_project_role(db, target, audio.project_id)
        if target_role is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Hãy thêm người dùng vào project trước khi giao file.",
            )
        audio.assignee_id = target.id
        audio.due_at = body.due_at

        existing_task = (
            db.execute(
                select(Task).where(
                    Task.audio_id == audio.id,
                    Task.type == "annotate",
                    Task.state != "done",
                )
            ).scalar_one_or_none()
        )
        if existing_task is None:
            db.add(
                Task(
                    project_id=audio.project_id,
                    audio_id=audio.id,
                    assignee_id=target.id,
                    type="annotate",
                    segment_ids=[],
                    due_at=body.due_at,
                    state="todo",
                )
            )
        else:
            existing_task.assignee_id = target.id
            existing_task.due_at = body.due_at
            existing_task.state = "todo"
        after_payload: dict[str, Any] = {
            "assignee_id": target.id,
            "assignee_email": target.email,
            "due_at": body.due_at.isoformat() if body.due_at else None,
        }
    else:
        audio.assignee_id = None
        audio.due_at = None
        db.execute(
            delete(Task).where(
                Task.audio_id == audio.id,
                Task.type == "annotate",
                Task.state != "done",
            )
        )
        after_payload = {"assignee_id": None}

    db.add(
        AuditLog(
            user_id=current_user.id,
            project_id=audio.project_id,
            entity="audio_file",
            entity_id=audio.id,
            action="assign",
            before={"assignee_id": before_assignee},
            after=after_payload,
        )
    )
    db.commit()
    return IngestService(db=db, storage=storage, settings=settings).get_audio_detail(audio.id)


@router.post(
    "/projects/{project_id}/audio:assign-split",
    response_model=BatchAssignSplitResponse,
    summary="Giao file (1 người), chia đều đoạn liên tiếp (>=2 người) hoặc hủy giao",
)
def assign_split_audio(
    project_id: str,
    body: BatchAssignSplitRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> BatchAssignSplitResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)

    audio_ids = list(dict.fromkeys(body.audio_ids))
    assignee_ids = list(dict.fromkeys(uid for uid in body.assignee_ids if uid))

    audios: list[AudioFile] = []
    for chunk in _chunked(audio_ids):
        audios.extend(
            db.execute(
                select(AudioFile).where(
                    AudioFile.project_id == project_id,
                    AudioFile.id.in_(chunk),
                )
            )
            .scalars()
            .all()
        )
    epoch_sort = datetime.min.replace(tzinfo=UTC)
    audios.sort(key=lambda a: (ensure_utc(a.created_at) or epoch_sort, a.id))
    if not audios:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy file audio nào thuộc project này.",
        )

    target_users: dict[str, User] = {}
    for uid in assignee_ids:
        target = db.get(User, uid)
        if target is None or not target.active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Người được giao ({uid}) không tồn tại hoặc đã bị khóa.",
            )
        if resolve_project_role(db, target, project_id) is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{target.email} chưa là thành viên của project {project_id}.",
            )
        target_users[uid] = target

    target_audio_ids = [a.id for a in audios]
    segs_by_audio, done_seg_ids = classify_audio_segments_done(db, target_audio_ids)
    total_segments = sum(len(segs_by_audio[a.id]) for a in audios)
    preserved_done_segments = 0
    remaining_segments = 0
    moved_segments = 0

    if len(assignee_ids) == 0:
        for audio in audios:
            audio.assignee_id = None
            audio.due_at = None
            db.execute(
                delete(Task).where(
                    Task.audio_id == audio.id,
                    Task.type == "annotate",
                    Task.state != "done",
                )
            )
            db.add(
                AuditLog(
                    user_id=current_user.id,
                    project_id=project_id,
                    entity="audio_file",
                    entity_id=audio.id,
                    action="unassign",
                )
            )
        db.commit()
        svc = IngestService(db=db, storage=storage, settings=settings)
        return BatchAssignSplitResponse(
            project_id=project_id,
            updated_audio_count=len(audios),
            total_segments=total_segments,
            remaining_segments=sum(
                1
                for a in audios
                for s in segs_by_audio[a.id]
                if s.id not in done_seg_ids
            ),
            preserved_done_segments=len(done_seg_ids),
            moved_segments=0,
            per_assignee=[],
            files=svc._to_detail_responses(audios),
        )

    # Load all existing annotate tasks across target files (chronological).
    existing_tasks: list[Task] = []
    for chunk in _chunked(target_audio_ids):
        existing_tasks.extend(
            db.execute(
                select(Task).where(Task.audio_id.in_(chunk), Task.type == "annotate")
            )
            .scalars()
            .all()
        )
    existing_tasks.sort(key=lambda t: (ensure_utc(t.created_at) or epoch_sort, t.id))
    existing_owner_order: list[str] = []
    owner_of_seg: dict[str, str] = {}
    audio_order: dict[str, int] = {a.id: i for i, a in enumerate(audios)}
    seg_order: dict[str, tuple[int, int, str]] = {}

    for a in audios:
        for idx, s in enumerate(segs_by_audio[a.id]):
            seg_order[s.id] = (audio_order[a.id], idx, s.id)

    tasks_by_audio: dict[str, list[Task]] = {a.id: [] for a in audios}
    for t in existing_tasks:
        tasks_by_audio.setdefault(t.audio_id, []).append(t)
        if t.assignee_id not in existing_owner_order:
            existing_owner_order.append(t.assignee_id)
        t_segs = list(t.segment_ids or [])
        if t_segs:
            for sid in t_segs:
                owner_of_seg[sid] = t.assignee_id
        else:
            for s in segs_by_audio.get(t.audio_id, []):
                owner_of_seg.setdefault(s.id, t.assignee_id)

    for a in audios:
        if a.assignee_id:
            if a.assignee_id not in existing_owner_order:
                existing_owner_order.append(a.assignee_id)
            if not tasks_by_audio.get(a.id):
                for s in segs_by_audio.get(a.id, []):
                    owner_of_seg.setdefault(s.id, a.assignee_id)

    # Load active existing owners into target_users if not already loaded.
    for uid in existing_owner_order:
        if uid not in target_users:
            u = db.get(User, uid)
            if u is not None:
                target_users[uid] = u

    # Partition every segment into done (locked) vs unworked (eligible for tail-stealing).
    done_by_user: dict[str, dict[str, list[str]]] = {}
    existing_unworked: dict[str, list[tuple[str, str]]] = {}
    free_pool: list[tuple[str, str]] = []
    active_existing_with_unworked: list[str] = []

    for a in audios:
        for s in segs_by_audio[a.id]:
            if s.id in done_seg_ids:
                locked_owner = s.last_editor_id or owner_of_seg.get(s.id)
                if locked_owner:
                    done_by_user.setdefault(locked_owner, {}).setdefault(a.id, []).append(s.id)
                    if locked_owner not in target_users:
                        lu = db.get(User, locked_owner)
                        if lu is not None:
                            target_users[locked_owner] = lu
                preserved_done_segments += 1
            else:
                cur_owner = owner_of_seg.get(s.id)
                if cur_owner and cur_owner in target_users and target_users[cur_owner].active:
                    existing_unworked.setdefault(cur_owner, []).append((a.id, s.id))
                else:
                    free_pool.append((a.id, s.id))

    for uid in existing_owner_order:
        if existing_unworked.get(uid):
            active_existing_with_unworked.append(uid)

    # Pure fresh single-assignee full-file shortcut (no existing owners or worked segments).
    if (
        len(assignee_ids) == 1
        and not active_existing_with_unworked
        and preserved_done_segments == 0
    ):
        uid = assignee_ids[0]
        target = target_users[uid]
        for audio in audios:
            db.execute(
                delete(Task).where(
                    Task.audio_id == audio.id,
                    Task.type == "annotate",
                )
            )
            audio.assignee_id = uid
            audio.due_at = body.due_at if body.due_at is not None else audio.due_at
            explicit_seg_ids = [s.id for s in segs_by_audio.get(audio.id, [])]
            db.add(
                Task(
                    project_id=project_id,
                    audio_id=audio.id,
                    assignee_id=uid,
                    type="annotate",
                    segment_ids=explicit_seg_ids,
                    due_at=audio.due_at,
                    state="todo",
                )
            )
            db.add(
                AuditLog(
                    user_id=current_user.id,
                    project_id=project_id,
                    entity="audio_file",
                    entity_id=audio.id,
                    action="assign",
                    after={
                        "assignee_id": uid,
                        "assignee_email": target.email,
                        "due_at": audio.due_at.isoformat() if audio.due_at else None,
                    },
                )
            )
        db.commit()
        svc = IngestService(db=db, storage=storage, settings=settings)
        return BatchAssignSplitResponse(
            project_id=project_id,
            updated_audio_count=len(audios),
            total_segments=total_segments,
            remaining_segments=total_segments,
            preserved_done_segments=0,
            moved_segments=total_segments,
            per_assignee=[
                AssigneeSplitSummary(
                    assignee_id=uid,
                    assignee_name=target.full_name or target.email,
                    segment_count=total_segments,
                    done_segment_count=0,
                    remaining_segment_count=total_segments,
                    file_count=len(audios),
                )
            ],
            files=svc._to_detail_responses(audios),
        )

    # Determine participants: rebalance keeps active existing owners; replace uses only selected.
    if body.mode == "rebalance":
        participants = list(active_existing_with_unworked)
        for uid in assignee_ids:
            if uid not in participants:
                participants.append(uid)
    else:
        participants = list(assignee_ids)
        participant_set = set(participants)
        for uid, items in list(existing_unworked.items()):
            if uid not in participant_set:
                free_pool.extend(items)
                existing_unworked[uid] = []

    total_unworked = len(free_pool) + sum(len(existing_unworked.get(u, [])) for u in participants)
    remaining_segments = total_unworked
    if total_unworked == 0:
        if total_segments == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Các file đã chọn chưa có đoạn VAD để chia đều. "
                    "Hãy chờ pipeline hoàn tất hoặc giao nguyên file cho 1 người."
                ),
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Tất cả các đoạn trong file đã chọn đều đã được làm xong, "
                "không còn đoạn chưa làm để san đều."
            ),
        )

    # Minimum-movement Tail-Stealing rebalance algorithm.
    k = len(participants)
    base, rem = divmod(total_unworked, k)
    target_counts: dict[str, int] = {u: base for u in participants}
    if rem > 0:
        surplus_ranked = sorted(
            [u for u in participants if len(existing_unworked.get(u, [])) > base],
            key=lambda u: len(existing_unworked.get(u, [])),
            reverse=True,
        )
        assigned_extra = 0
        for u in surplus_ranked:
            if assigned_extra >= rem:
                break
            target_counts[u] += 1
            assigned_extra += 1
        if assigned_extra < rem:
            for u in participants:
                if assigned_extra >= rem:
                    break
                if target_counts[u] == base:
                    target_counts[u] += 1
                    assigned_extra += 1

    unworked_assigned: dict[str, list[tuple[str, str]]] = {
        u: list(existing_unworked.get(u, [])) for u in participants
    }
    donor_pool: list[tuple[str, str]] = list(free_pool)

    # Step 1: Trim ONLY from the tail of overloaded annotators.
    for u in participants:
        cur = unworked_assigned[u]
        cap = target_counts[u]
        if len(cur) > cap:
            donor_pool.extend(cur[cap:])
            unworked_assigned[u] = cur[:cap]

    # Step 2: Sort donor pool chronologically and fill underloaded / newcomer annotators.
    donor_pool.sort(key=lambda pair: seg_order[pair[1]])
    cursor = 0
    for u in participants:
        need = target_counts[u] - len(unworked_assigned[u])
        if need > 0:
            chunk = donor_pool[cursor : cursor + need]
            cursor += need
            unworked_assigned[u].extend(chunk)
            moved_segments += sum(1 for _aid, sid in chunk if owner_of_seg.get(sid) != u)

    # Persist Tasks cleanly per audio (combining locked done segments + newly assigned unworked).
    per_assignee_total: dict[str, int] = {u: 0 for u in participants}
    per_assignee_done: dict[str, int] = {u: 0 for u in participants}
    per_assignee_rem: dict[str, int] = {u: 0 for u in participants}
    per_assignee_files: dict[str, set[str]] = {u: set() for u in participants}

    unworked_by_audio_user: dict[str, dict[str, list[str]]] = {a.id: {} for a in audios}
    for u, items in unworked_assigned.items():
        for aid, sid in items:
            unworked_by_audio_user[aid].setdefault(u, []).append(sid)

    for audio in audios:
        db.execute(
            delete(Task).where(
                Task.audio_id == audio.id,
                Task.type == "annotate",
            )
        )
        audio.due_at = body.due_at if body.due_at is not None else audio.due_at
        audio_users: set[str] = set(unworked_by_audio_user[audio.id].keys())
        for u, a_map in done_by_user.items():
            if a_map.get(audio.id):
                audio_users.add(u)

        breakdown: dict[str, dict[str, int]] = {}
        for u in sorted(audio_users):
            locked_sids = done_by_user.get(u, {}).get(audio.id, [])
            open_sids = unworked_by_audio_user[audio.id].get(u, [])
            merged = sorted(set(locked_sids + open_sids), key=lambda sid: seg_order[sid])
            if not merged:
                continue
            state = "done" if not open_sids else "todo"
            db.add(
                Task(
                    project_id=project_id,
                    audio_id=audio.id,
                    assignee_id=u,
                    type="annotate",
                    segment_ids=merged,
                    due_at=audio.due_at,
                    state=state,
                )
            )
            breakdown[u] = {"total": len(merged), "done": len(locked_sids), "rem": len(open_sids)}
            if u in per_assignee_total:
                per_assignee_total[u] += len(merged)
                per_assignee_done[u] += len(locked_sids)
                per_assignee_rem[u] += len(open_sids)
                per_assignee_files[u].add(audio.id)

        audio.assignee_id = next(iter(breakdown)) if len(breakdown) == 1 else None
        db.add(
            AuditLog(
                user_id=current_user.id,
                project_id=project_id,
                entity="audio_file",
                entity_id=audio.id,
                action="assign_rebalance" if body.mode == "rebalance" else "assign_split",
                after={
                    "mode": body.mode,
                    "moved_segments": moved_segments,
                    "preserved_done_segments": preserved_done_segments,
                    "breakdown": breakdown,
                    "due_at": audio.due_at.isoformat() if audio.due_at else None,
                },
            )
        )

    db.commit()
    svc = IngestService(db=db, storage=storage, settings=settings)
    return BatchAssignSplitResponse(
        project_id=project_id,
        updated_audio_count=len(audios),
        total_segments=total_segments,
        remaining_segments=remaining_segments,
        preserved_done_segments=preserved_done_segments,
        moved_segments=moved_segments,
        per_assignee=[
            AssigneeSplitSummary(
                assignee_id=uid,
                assignee_name=(
                    target_users[uid].full_name or target_users[uid].email
                    if uid in target_users
                    else uid
                ),
                segment_count=per_assignee_total[uid],
                done_segment_count=per_assignee_done[uid],
                remaining_segment_count=per_assignee_rem[uid],
                file_count=len(per_assignee_files[uid]),
            )
            for uid in participants
        ],
        files=svc._to_detail_responses(audios),
    )


@router.post(
    "/projects/{project_id}/segments:assign",
    response_model=BatchAssignSegmentsResponse,
    summary="Giao, chia đều hoặc gỡ phân công theo danh sách segment_ids cụ thể",
)
def assign_segments(
    project_id: str,
    body: BatchAssignSegmentsRequest,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> BatchAssignSegmentsResponse:
    require_project_roles(db, current_user, project_id, ADMIN_ROLES)

    req_seg_ids = list(dict.fromkeys(sid for sid in body.segment_ids if sid))
    assignee_ids = list(dict.fromkeys(uid for uid in body.assignee_ids if uid))
    if not req_seg_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Danh sách đoạn cần phân công đang trống.",
        )

    target_users: dict[str, User] = {}
    for uid in assignee_ids:
        target = db.get(User, uid)
        if target is None or not target.active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Người được giao ({uid}) không tồn tại hoặc đã bị khóa.",
            )
        if resolve_project_role(db, target, project_id) is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{target.email} chưa là thành viên của project {project_id}.",
            )
        target_users[uid] = target

    matched_rows: list[Any] = []
    for chunk in _chunked(req_seg_ids):
        matched_rows.extend(
            db.execute(
                select(Segment, AudioFile)
                .join(AudioFile, AudioFile.id == Segment.audio_id)
                .where(
                    AudioFile.project_id == project_id,
                    Segment.superseded.is_(False),
                    Segment.id.in_(chunk),
                )
            ).all()
        )
    if not matched_rows:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy đoạn hợp lệ nào thuộc project này.",
        )

    audio_map: dict[str, AudioFile] = {}
    for _seg, audio in matched_rows:
        audio_map[audio.id] = audio
    epoch = datetime.min.replace(tzinfo=UTC)
    audios = sorted(
        audio_map.values(),
        key=lambda a: (ensure_utc(a.created_at) or epoch, a.id),
    )
    affected_audio_ids = [a.id for a in audios]
    selected_seg_set = {seg.id for seg, _a in matched_rows}

    segs_by_audio, done_seg_ids = classify_audio_segments_done(db, affected_audio_ids)
    seg_order: dict[str, tuple[int, int, str]] = {}
    for a_idx, a in enumerate(audios):
        for s_idx, s in enumerate(segs_by_audio.get(a.id, [])):
            seg_order[s.id] = (a_idx, s_idx, s.id)

    # Load existing annotate tasks and expand legacy segment_ids=[] into explicit ownership.
    existing_tasks = []
    for chunk in _chunked(affected_audio_ids):
        existing_tasks.extend(
            db.execute(
                select(Task).where(Task.audio_id.in_(chunk), Task.type == "annotate")
            )
            .scalars()
            .all()
        )
    existing_tasks.sort(key=lambda t: (ensure_utc(t.created_at) or epoch, t.id))
    tasks_by_audio: dict[str, list[Task]] = {aid: [] for aid in affected_audio_ids}
    owner_of_seg: dict[str, str] = {}
    for t in existing_tasks:
        tasks_by_audio.setdefault(t.audio_id, []).append(t)
        t_sids = list(t.segment_ids or [])
        if t_sids:
            for sid in t_sids:
                owner_of_seg[sid] = t.assignee_id
        else:
            for s in segs_by_audio.get(t.audio_id, []):
                owner_of_seg.setdefault(s.id, t.assignee_id)
    for a in audios:
        if a.assignee_id and not tasks_by_audio.get(a.id):
            for s in segs_by_audio.get(a.id, []):
                owner_of_seg.setdefault(s.id, a.assignee_id)

    ordered_selected = sorted(
        (sid for sid in selected_seg_set if sid in seg_order),
        key=lambda sid: seg_order[sid],
    )
    skipped_done = 0
    editable_seg_ids: list[str] = []
    for sid in ordered_selected:
        if sid in done_seg_ids:
            skipped_done += 1
        else:
            editable_seg_ids.append(sid)

    assigned_count = 0
    unassigned_count = 0
    assigned_by_user: dict[str, int] = {uid: 0 for uid in assignee_ids}
    if len(assignee_ids) == 0:
        for sid in editable_seg_ids:
            owner_of_seg.pop(sid, None)
        unassigned_count = len(editable_seg_ids)
    else:
        k = len(assignee_ids)
        base, rem = divmod(len(editable_seg_ids), k)
        cursor = 0
        for idx, uid in enumerate(assignee_ids):
            take = base + (1 if idx < rem else 0)
            chunk = editable_seg_ids[cursor : cursor + take]
            cursor += take
            for sid in chunk:
                owner_of_seg[sid] = uid
            assigned_by_user[uid] = len(chunk)
        assigned_count = len(editable_seg_ids)

    user_total_files: dict[str, set[str]] = {uid: set() for uid in assignee_ids}
    user_total_segs: dict[str, int] = {uid: 0 for uid in assignee_ids}
    user_done_segs: dict[str, int] = {uid: 0 for uid in assignee_ids}
    user_rem_segs: dict[str, int] = {uid: 0 for uid in assignee_ids}

    for audio in audios:
        audio_segs = segs_by_audio.get(audio.id, [])
        db.execute(
            delete(Task).where(
                Task.audio_id == audio.id,
                Task.type == "annotate",
            )
        )
        per_user_sids: dict[str, list[str]] = {}
        for s in audio_segs:
            uid = owner_of_seg.get(s.id)
            if uid:
                per_user_sids.setdefault(uid, []).append(s.id)

        audio_due = body.due_at if body.due_at is not None else audio.due_at
        if body.due_at is not None:
            audio.due_at = body.due_at

        breakdown: dict[str, dict[str, int]] = {}
        for uid, sids in sorted(per_user_sids.items()):
            ordered = sorted(sids, key=lambda sid: seg_order[sid])
            done_cnt = sum(1 for sid in ordered if sid in done_seg_ids)
            rem_cnt = len(ordered) - done_cnt
            db.add(
                Task(
                    project_id=project_id,
                    audio_id=audio.id,
                    assignee_id=uid,
                    type="annotate",
                    segment_ids=ordered,
                    due_at=audio_due,
                    state="done" if rem_cnt == 0 else "todo",
                )
            )
            breakdown[uid] = {"total": len(ordered), "done": done_cnt, "rem": rem_cnt}
            if uid in user_total_segs:
                user_total_files[uid].add(audio.id)
                user_total_segs[uid] += len(ordered)
                user_done_segs[uid] += done_cnt
                user_rem_segs[uid] += rem_cnt

        all_owned = len(per_user_sids) == 1 and sum(
            len(v) for v in per_user_sids.values()
        ) == len(audio_segs)
        audio.assignee_id = next(iter(per_user_sids)) if all_owned else None

        db.add(
            AuditLog(
                user_id=current_user.id,
                project_id=project_id,
                entity="audio_file",
                entity_id=audio.id,
                action="assign_segments",
                after={
                    "selected_count": sum(1 for s in audio_segs if s.id in selected_seg_set),
                    "assignee_ids": assignee_ids,
                    "skipped_done_segments": skipped_done,
                    "breakdown": breakdown,
                    "due_at": audio_due.isoformat() if audio_due else None,
                },
            )
        )

    db.commit()
    return BatchAssignSegmentsResponse(
        project_id=project_id,
        requested_count=len(ordered_selected),
        assigned_count=assigned_count,
        unassigned_count=unassigned_count,
        skipped_done_segments=skipped_done,
        updated_audio_ids=affected_audio_ids,
        per_assignee=[
            AssigneeSplitSummary(
                assignee_id=uid,
                assignee_name=target_users[uid].full_name or target_users[uid].email,
                segment_count=assigned_by_user[uid],
                done_segment_count=user_done_segs[uid],
                remaining_segment_count=user_rem_segs[uid],
                file_count=len(user_total_files[uid]),
            )
            for uid in assignee_ids
        ],
    )


@router.get(
    "/me/queue",
    response_model=list[AudioFileDetailResponse],
    summary="Hàng đợi file audio được giao cho tài khoản hiện tại",
)
def my_queue(
    project_id: Annotated[str | None, Query()] = None,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
    storage: MinioStorageService = Depends(get_storage_service),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> list[AudioFileDetailResponse]:
    assigned_ids = get_user_assigned_audio_ids(db, current_user.id, project_id=project_id)
    if not assigned_ids:
        return []
    assigned_list = list(assigned_ids)
    stmt = select(AudioFile)
    if project_id:
        stmt = stmt.where(AudioFile.project_id == project_id)
    if len(assigned_list) <= 400:
        stmt = stmt.where(
            or_(AudioFile.assignee_id == current_user.id, AudioFile.id.in_(assigned_list))
        )
    stmt = stmt.order_by(AudioFile.due_at.asc().nulls_last(), AudioFile.created_at.desc())
    rows = list(db.execute(stmt).scalars().all())
    if len(assigned_list) > 400:
        rows = [
            r for r in rows if r.assignee_id == current_user.id or r.id in assigned_ids
        ]
    svc = IngestService(db=db, storage=storage, settings=settings)
    return svc._to_detail_responses(rows, for_user_id=current_user.id)


@router.get(
    "/me/history",
    response_model=list[AuditLogEntry],
    summary="Lịch sử thao tác của chính tài khoản hiện tại",
)
def my_history(
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    current_user: User = Depends(get_current_user),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> list[AuditLogEntry]:
    rows = (
        db.execute(
            select(AuditLog)
            .where(AuditLog.user_id == current_user.id)
            .order_by(AuditLog.at.desc())
            .limit(limit)
        )
        .scalars()
        .all()
    )
    return [
        AuditLogEntry(
            id=r.id,
            project_id=r.project_id,
            user_id=r.user_id,
            user_email=current_user.email,
            user_name=current_user.full_name,
            entity=r.entity,
            entity_id=r.entity_id,
            action=r.action,
            before=r.before,
            after=r.after,
            at=ensure_utc(r.at),
        )
        for r in rows
    ]
