"""Sprint 0 stub routers matching docs/contracts/openapi.yaml (return 501)."""

from fastapi import APIRouter, HTTPException, status


def _not_implemented(feature: str) -> None:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail=f"{feature} is scheduled for a later sprint (Sprint 0 contract stub).",
    )


models_router = APIRouter(prefix="/models", tags=["models"])
audio_router = APIRouter(prefix="/audio", tags=["audio"])
segments_router = APIRouter(prefix="/segments", tags=["segments"])
tasks_router = APIRouter(prefix="/tasks", tags=["tasks"])
reviews_router = APIRouter(prefix="/reviews", tags=["reviews"])
tts_router = APIRouter(prefix="/tts", tags=["tts"])


@models_router.patch("")
def update_models() -> None:
    _not_implemented("PATCH /models")


@audio_router.post("/{audio_id}/transcripts:import")
def import_transcripts(audio_id: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}/transcripts:import")


@audio_router.post("/{audio_id}/segments")
def create_segment(audio_id: str) -> None:
    _not_implemented(f"POST /audio/{audio_id}/segments")


@segments_router.put("/{segment_id}/draft")
def save_draft(segment_id: str) -> None:
    _not_implemented(f"PUT /segments/{segment_id}/draft")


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


@tts_router.post("/eval-sets")
def create_tts_eval_set() -> None:
    _not_implemented("POST /tts/eval-sets (v1.1)")


@tts_router.post("/ratings")
def create_tts_rating() -> None:
    _not_implemented("POST /tts/ratings (v1.1)")
