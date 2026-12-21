"""Celery application with split CPU and GPU queues."""

import os

from celery import Celery

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

celery_app = Celery(
    "voice_pipeline",
    broker=REDIS_URL,
    backend=REDIS_URL,
    include=["voice_pipeline.tasks.steps"],
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="Asia/Ho_Chi_Minh",
    enable_utc=True,
    task_routes={
        "voice_pipeline.tasks.steps.step_normalize": {"queue": "cpu"},
        "voice_pipeline.tasks.steps.step_vad": {"queue": "cpu"},
        "voice_pipeline.tasks.steps.step_diarization": {"queue": "gpu"},
        "voice_pipeline.tasks.steps.step_asr": {"queue": "cpu"},
        "voice_pipeline.tasks.steps.step_llm": {"queue": "gpu"},
        "voice_pipeline.tasks.steps.step_classify": {"queue": "cpu"},
    },
)
