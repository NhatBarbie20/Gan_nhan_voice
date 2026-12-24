"""CLI tool to create users or reset passwords for VoiceLabel Studio.

Examples:
  uv run python -m voice_api.cli.manage_users create \
      --email admin@company.local --password "StrongPassword!" --name "Admin" --super-admin
  uv run python -m voice_api.cli.manage_users create \
      --email ann@company.local --password "UserPass123" --name "An" \
      --project proj_01 --role annotator
  uv run python -m voice_api.cli.manage_users reset-password \
      --email ann@company.local --password "NewPass123" --activate
"""

from __future__ import annotations

import argparse
import sys

from sqlalchemy import select

from voice_api.core.security import hash_password
from voice_api.db import session as db_session
from voice_api.db.models import Project, User, UserProjectRole


def _cmd_create(args: argparse.Namespace) -> int:
    email = args.email.strip().lower()
    if not email:
        print("Error: email cannot be empty.", file=sys.stderr)
        return 1
    if len(args.password) < 6:
        print("Error: password must be at least 6 characters.", file=sys.stderr)
        return 1

    db_session.init_db_for_runtime()
    with db_session.SessionLocal() as db:
        existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
        if existing is not None:
            print(f"Error: user already exists: {email}", file=sys.stderr)
            return 1

        user = User(
            email=email,
            full_name=(args.name or email.split("@", 1)[0]).strip(),
            password_hash=hash_password(args.password),
            is_super_admin=bool(args.super_admin),
            active=True,
            must_change_password=False,
        )
        db.add(user)
        db.flush()

        if args.project:
            project = db.get(Project, args.project)
            if project is None:
                print(f"Error: project not found: {args.project}", file=sys.stderr)
                db.rollback()
                return 1
            role = args.role or "annotator"
            db.add(UserProjectRole(user_id=user.id, project_id=project.id, role=role))

        db.commit()
        print(
            f"Created user id={user.id} email={user.email} "
            f"super_admin={user.is_super_admin} project={args.project or '-'}"
        )
    return 0


def _cmd_reset_password(args: argparse.Namespace) -> int:
    email = args.email.strip().lower()
    if len(args.password) < 6:
        print("Error: password must be at least 6 characters.", file=sys.stderr)
        return 1

    db_session.init_db_for_runtime()
    with db_session.SessionLocal() as db:
        user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
        if user is None:
            print(f"Error: user not found: {email}", file=sys.stderr)
            return 1
        user.password_hash = hash_password(args.password)
        user.must_change_password = False
        if args.activate:
            user.active = True
        db.commit()
        print(f"Reset password for {user.email} (active={user.active}).")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="VoiceLabel Studio user management CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_create = sub.add_parser("create", help="Create a new user account")
    p_create.add_argument("--email", required=True)
    p_create.add_argument("--password", required=True)
    p_create.add_argument("--name", default="")
    p_create.add_argument("--super-admin", action="store_true")
    p_create.add_argument("--project", default="")
    p_create.add_argument(
        "--role",
        choices=["admin", "reviewer", "annotator"],
        default="annotator",
    )
    p_create.set_defaults(func=_cmd_create)

    p_reset = sub.add_parser("reset-password", help="Reset a user's password")
    p_reset.add_argument("--email", required=True)
    p_reset.add_argument("--password", required=True)
    p_reset.add_argument("--activate", action="store_true")
    p_reset.set_defaults(func=_cmd_reset_password)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
