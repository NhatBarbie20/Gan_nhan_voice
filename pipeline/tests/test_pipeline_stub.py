"""Unit tests for Celery pipeline stubs, routing, and v3 priority/LLM guardrails."""

from voice_pipeline.adapters.base import (
    StubPipelineRunner,
    classify_segment_priority,
    should_reject_llm,
)
from voice_pipeline.celery_app import celery_app


def test_celery_routes_cpu_and_gpu_queues() -> None:
    routes = celery_app.conf.task_routes
    assert routes["voice_pipeline.tasks.steps.step_normalize"]["queue"] == "cpu"
    assert routes["voice_pipeline.tasks.steps.step_vad"]["queue"] == "cpu"
    assert routes["voice_pipeline.tasks.steps.step_asr"]["queue"] == "cpu"
    assert routes["voice_pipeline.tasks.steps.step_classify"]["queue"] == "cpu"
    assert routes["voice_pipeline.tasks.steps.step_diarization"]["queue"] == "gpu"
    assert routes["voice_pipeline.tasks.steps.step_llm"]["queue"] == "gpu"


def test_stub_pipeline_runner_returns_valid_contract() -> None:
    output = StubPipelineRunner().run("aud_test_001")
    assert output.audio_id == "aud_test_001"
    assert len(output.segments) == 4
    assert output.segments[1].speaker_local == "SPK_2"


def test_llm_15_percent_wer_guardrail() -> None:
    assert not should_reject_llm(
        "anh đau từ ngày mười năm tháng ba phải không",
        "anh đau từ ngày mười lăm tháng ba phải không",
    )
    assert should_reject_llm(
        "anh đau từ ngày mười năm",
        "bệnh nhân không sốt và ngủ ngon",
    )


def test_priority_classification_rules() -> None:
    # Green: avg >= 0.8, min >= 0.5, punctuation-only LLM change
    assert (
        classify_segment_priority(
            [0.9, 0.92, 0.88],
            "chào anh",
            "Chào anh!",
            llm_rejected=False,
            overlap=False,
            snr_db=25.0,
        )
        == "green"
    )
    # Red: overlap or SNR < 10dB or LLM rejected
    assert (
        classify_segment_priority(
            [0.9, 0.9],
            "chào anh",
            "Chào anh!",
            llm_rejected=False,
            overlap=True,
            snr_db=25.0,
        )
        == "red"
    )
    assert (
        classify_segment_priority(
            [0.9, 0.9],
            "chào anh",
            "Chào anh!",
            llm_rejected=False,
            overlap=False,
            snr_db=8.5,
        )
        == "red"
    )
    # Yellow: low-confidence word or word change
    assert (
        classify_segment_priority(
            [0.9, 0.45, 0.9],
            "chào anh",
            "Chào anh!",
            llm_rejected=False,
            overlap=False,
            snr_db=20.0,
        )
        == "yellow"
    )
