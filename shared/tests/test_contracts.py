"""Contract and Vietnamese text normalization tests."""

import json
from pathlib import Path

from vn_voice_shared.contracts import PipelineOutput
from vn_voice_shared.text_norm import (
    compute_wer,
    normalize_vietnamese_text,
    resolve_correct_verdict_text,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_sample_pipeline_output_matches_contract() -> None:
    sample_path = REPO_ROOT / "docs" / "contracts" / "sample-pipeline-output.json"
    payload = json.loads(sample_path.read_text(encoding="utf-8"))
    parsed = PipelineOutput.model_validate(payload)

    assert parsed.audio_id == "aud_0042"
    assert len(parsed.segments) == 4
    assert {seg.priority for seg in parsed.segments} == {"green", "yellow", "red"}
    assert len(parsed.overlap_regions) == 1


def test_normalize_vietnamese_text_strips_punct_and_cases() -> None:
    raw = "Chào anh, hôm nay anh thấy trong người thế nào?"
    assert normalize_vietnamese_text(raw) == "chào anh hôm nay anh thấy trong người thế nào"


def test_compute_wer() -> None:
    assert compute_wer("chào anh", "Chào anh!") == 0.0
    assert compute_wer("anh đau ngày mười năm", "anh đau ngày mười lăm") == 0.2


def test_resolve_correct_verdict_text_follows_v3_rule() -> None:
    asr = "chào anh hôm nay anh khỏe không"
    llm_punct = "Chào anh, hôm nay anh khỏe không?"
    assert resolve_correct_verdict_text(asr, llm_punct) == llm_punct

    llm_changed_words = "Chào anh, hôm nay anh thấy khỏe không?"
    assert resolve_correct_verdict_text(asr, llm_changed_words) == asr
    assert resolve_correct_verdict_text(asr, None) == asr
