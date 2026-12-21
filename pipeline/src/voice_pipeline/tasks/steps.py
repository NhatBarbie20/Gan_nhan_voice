"""Six Celery step tasks (Sprint 0 stubs wired to cpu/gpu queues)."""

from typing import Any

from voice_pipeline.adapters.base import StubPipelineRunner
from voice_pipeline.celery_app import celery_app


def _stub_step(step: str, audio_id: str) -> dict[str, Any]:
    return {"audio_id": audio_id, "step": step, "state": "succeeded", "mode": "stub"}


@celery_app.task(name="voice_pipeline.tasks.steps.step_normalize")
def step_normalize(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("normalize", audio_id)


@celery_app.task(name="voice_pipeline.tasks.steps.step_vad")
def step_vad(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("vad", audio_id)


@celery_app.task(name="voice_pipeline.tasks.steps.step_diarization")
def step_diarization(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("diarization", audio_id)


@celery_app.task(name="voice_pipeline.tasks.steps.step_asr")
def step_asr(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("asr", audio_id)


@celery_app.task(name="voice_pipeline.tasks.steps.step_llm")
def step_llm(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("llm", audio_id)


@celery_app.task(name="voice_pipeline.tasks.steps.step_classify")
def step_classify(audio_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    return _stub_step("classify", audio_id)


def run_pipeline_stub(audio_id: str) -> dict[str, Any]:
    """Run the synchronous Sprint 0 stub returning contract-validated JSON output."""
    return StubPipelineRunner().run(audio_id).model_dump()
