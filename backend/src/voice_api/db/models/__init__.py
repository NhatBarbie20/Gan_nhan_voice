"""Export all ORM models so Alembic metadata discovers every table."""

from voice_api.db.base import Base
from voice_api.db.models.audio import AudioFile, FileSpeaker, Job, Speaker
from voice_api.db.models.projects import ModelRegistry, Project
from voice_api.db.models.segments import (
    AsrJudgement,
    OverlapRegion,
    Segment,
    SegmentLineage,
    Transcript,
    TranscriptDraft,
)
from voice_api.db.models.tts import TtsEvalSet, TtsRating
from voice_api.db.models.users import User, UserProjectRole
from voice_api.db.models.workflow import AuditLog, ExportJob, Review, Task

__all__ = [
    "AsrJudgement",
    "AudioFile",
    "AuditLog",
    "Base",
    "ExportJob",
    "FileSpeaker",
    "Job",
    "ModelRegistry",
    "OverlapRegion",
    "Project",
    "Review",
    "Segment",
    "SegmentLineage",
    "Speaker",
    "Task",
    "Transcript",
    "TranscriptDraft",
    "TtsEvalSet",
    "TtsRating",
    "User",
    "UserProjectRole",
]
