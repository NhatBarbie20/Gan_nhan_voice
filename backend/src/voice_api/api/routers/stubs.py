"""Sprint 0 stub routers matching docs/contracts/openapi.yaml (return 501)."""

from fastapi import APIRouter, HTTPException, status


def _not_implemented(feature: str) -> None:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail=f"{feature} is scheduled for a later sprint (Sprint 0 contract stub).",
    )


auth_router = APIRouter(prefix="/auth", tags=["auth"])
users_router = APIRouter(prefix="/users", tags=["users"])
models_router = APIRouter(prefix="/models", tags=["models"])
projects_router = APIRouter(prefix="/projects", tags=["projects"])
audio_router = APIRouter(prefix="/audio", tags=["audio"])
segments_router = APIRouter(prefix="/segments", tags=["segments"])
tasks_router = APIRouter(prefix="/tasks", tags=["tasks"])
reviews_router = APIRouter(prefix="/reviews", tags=["reviews"])
exports_router = APIRouter(prefix="/exports", tags=["exports"])
tts_router = APIRouter(prefix="/tts", tags=["tts"])


@auth_router.post("/login")
def login() -> None:
    _not_implemented("POST /auth/login")


@auth_router.post("/refresh")
def refresh() -> None:
    _not_implemented("POST /auth/refresh")


@users_router.get("")
def list_users() -> None:
    _not_implemented("GET /users")


@users_router.post("")
def create_user() -> None:
    _not_implemented("POST /users")


@users_router.patch("/{user_id}")
def update_user(user_id: str) -> None:
    _not_implemented(f"PATCH /users/{user_id}")


@models_router.get("")
def list_models() -> None:
    _not_implemented("GET /models")


@models_router.patch("")
def update_models() -> None:
    _not_implemented("PATCH /models")


@projects_router.get("")
def list_projects() -> None:
    _not_implemented("GET /projects")


@projects_router.post("")
def create_project() -> None:
    _not_implemented("POST /projects")


@projects_router.patch("/{project_id}")
def update_project(project_id: str) -> None:
    _not_implemented(f"PATCH /projects/{project_id}")


@projects_router.get("/{project_id}/members")
def list_members(project_id: str) -> None:
    _not_implemented(f"GET /projects/{project_id}/members")


@projects_router.post("/{project_id}/members")
def add_member(project_id: str) -> None:
    _not_implemented(f"POST /projects/{project_id}/members")


@projects_router.delete("/{project_id}/members/{user_id}")
def remove_member(project_id: str, user_id: str) -> None:
    _not_implemented(f"DELETE /projects/{project_id}/members/{user_id}")


@projects_router.get("/{project_id}/audio")
def list_project_audio(project_id: str) -> None:
    _not_implemented(f"GET /projects/{project_id}/audio")


@projects_router.post("/{project_id}/audio")
def upload_project_audio(project_id: str) -> None:
    _not_implemented(f"POST /projects/{project_id}/audio")


@projects_router.get("/{project_id}/stats")
def project_stats(project_id: str) -> None:
    _not_implemented(f"GET /projects/{project_id}/stats")


@projects_router.get("/{project_id}/audit-logs")
def project_audit_logs(project_id: str) -> None:
    _not_implemented(f"GET /projects/{project_id}/audit-logs")


@audio_router.get("/{audio_id}/media")
def get_media(audio_id: str) -> None:
    _not_implemented(f"GET /audio/{audio_id}/media")


@audio_router.post("/{audio_id}/transcripts:import")
def import_transcripts(audio_id: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}/transcripts:import")


@audio_router.post("/{audio_id}/pipeline:rerun")
def rerun_pipeline(audio_id: str, step: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}/pipeline:rerun?step={step}")


@audio_router.get("/{audio_id}/speakers")
def list_speakers(audio_id: str) -> None:
    _not_implemented(f"GET /audio/{audio_id}/speakers")


@audio_router.patch("/{audio_id}/speakers/{label}")
def patch_speaker(audio_id: str, label: str) -> None:
    _not_implemented(f"PATCH /audio/{audio_id}/speakers/{label}")


@audio_router.get("/{audio_id}/segments")
def list_segments(audio_id: str) -> None:
    _not_implemented(f"GET /audio/{audio_id}/segments")


@audio_router.post("/{audio_id}/segments")
def create_segment(audio_id: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}/segments")


@audio_router.post("/{audio_id}:submit")
def submit_audio(audio_id: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}:submit")


@segments_router.patch("/{segment_id}")
def patch_segment(segment_id: str) -> None:
    _not_implemented(f"PATCH /segments/{segment_id}")


@segments_router.put("/{segment_id}/draft")
def save_draft(segment_id: str) -> None:
    _not_implemented(f"PUT /segments/{segment_id}/draft")


@segments_router.put("/{segment_id}/transcript")
def save_transcript(segment_id: str) -> None:
    _not_implemented(f"PUT /segments/{segment_id}/transcript")


@segments_router.post("/{segment_id}/verdict")
def record_verdict(segment_id: str) -> None:
    _not_implemented(f"POST /segments/{segment_id}/verdict")


@segments_router.post("/{segment_id}:split")
def split_segment(segment_id: str) -> None:
    _not_implemented(f"POST /segments/{segment_id}:split")


@segments_router.post(":merge")
def merge_segments() -> None:
    _not_implemented("POST /segments:merge")


@segments_router.post("/{segment_id}:reopen")
def reopen_segment(segment_id: str) -> None:
    _not_implemented(f"POST /segments/{segment_id}:reopen")


@tasks_router.get("/me")
def my_tasks() -> None:
    _not_implemented("GET /tasks/me")


@tasks_router.post("")
def create_task() -> None:
    _not_implemented("POST /tasks")


@reviews_router.post("")
def submit_review() -> None:
    _not_implemented("POST /reviews")


@exports_router.post("")
def create_export() -> None:
    _not_implemented("POST /exports")


@exports_router.get("/{export_id}")
def get_export(export_id: str) -> None:
    _not_implemented(f"GET /exports/{export_id}")


@tts_router.post("/eval-sets")
def create_tts_eval_set() -> None:
    _not_implemented("POST /tts/eval-sets (v1.1)")


@tts_router.post("/ratings")
def create_tts_rating() -> None:
    _not_implemented("POST /tts/ratings (v1.1)")
