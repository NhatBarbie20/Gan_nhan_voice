"""Abstract adapter interfaces for the 6-step AI pipeline + deterministic stub runner."""

from __future__ import annotations

import json
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from vn_voice_shared.contracts import PipelineInput, PipelineOutput, SegmentPriority
from vn_voice_shared.text_norm import compute_wer, is_punctuation_or_case_only_change


class NormalizeAdapter(ABC):
    @abstractmethod
    def run(self, payload: PipelineInput) -> dict[str, Any]: ...


class VadAdapter(ABC):
    @abstractmethod
    def run(self, payload: PipelineInput) -> list[dict[str, Any]]: ...


class DiarizationAdapter(ABC):
    @abstractmethod
    def run(self, payload: PipelineInput, segments: list[dict[str, Any]]) -> dict[str, Any]: ...


class AsrAdapter(ABC):
    @abstractmethod
    def run(
        self, payload: PipelineInput, segments: list[dict[str, Any]]
    ) -> list[dict[str, Any]]: ...


class LlmAdapter(ABC):
    @abstractmethod
    def run(
        self, payload: PipelineInput, segments: list[dict[str, Any]]
    ) -> list[dict[str, Any]]: ...


class ClassifyAdapter(ABC):
    @abstractmethod
    def run(self, segments: list[dict[str, Any]]) -> list[dict[str, Any]]: ...


def classify_segment_priority(
    word_probs: list[float],
    asr_text: str,
    llm_text: str | None,
    llm_rejected: bool,
    overlap: bool,
    snr_db: float,
) -> SegmentPriority:
    """Apply the v3 priority classification thresholds."""
    avg_p = sum(word_probs) / len(word_probs) if word_probs else 0.0
    min_p = min(word_probs) if word_probs else 0.0

    if avg_p < 0.6 or llm_rejected or overlap or snr_db < 10.0:
        return "red"
    punct_only = llm_text is None or is_punctuation_or_case_only_change(asr_text, llm_text)
    if avg_p >= 0.8 and min_p >= 0.5 and punct_only:
        return "green"
    return "yellow"


def should_reject_llm(asr_text: str, llm_spoken_text: str, max_wer_drift: float = 0.15) -> bool:
    """Reject LLM post-processing when reading-form WER drift exceeds threshold (default 15%)."""
    return compute_wer(asr_text, llm_spoken_text) > max_wer_drift


class StubPipelineRunner:
    """Loads the Sprint 0 sample output JSON to let Backend & Frontend integrate without GPUs."""

    def __init__(self, sample_path: Path | None = None) -> None:
        if sample_path is None:
            sample_path = (
                Path(__file__).resolve().parents[4]
                / "docs"
                / "contracts"
                / "sample-pipeline-output.json"
            )
        self.sample_path = sample_path

    def run(self, audio_id: str) -> PipelineOutput:
        raw = json.loads(self.sample_path.read_text(encoding="utf-8"))
        raw["audio_id"] = audio_id
        return PipelineOutput.model_validate(raw)
