"""Shared Vietnamese text normalization, WER calculation, and v3 verdict helpers."""

from __future__ import annotations

import re
import unicodedata

_PUNCT_RE = re.compile(r"[^\w\s]", flags=re.UNICODE)
_MULTISPACE_RE = re.compile(r"\s+")


def normalize_vietnamese_text(text: str) -> str:
    """Rule-based Vietnamese text normalizer used for all WER & diff checks.

    Sprint 0 skeleton implements:
    - Unicode NFC normalization
    - Lowercasing
    - Punctuation removal
    - Whitespace collapsing

    TODO (Sprint 2 — task B7): Expand numbers, dates (e.g. "15/3" -> "mười lăm tháng ba"),
    times, percentages, and clinical measurement units to canonical spoken form.
    """
    normalized = unicodedata.normalize("NFC", text).lower()
    normalized = _PUNCT_RE.sub(" ", normalized)
    normalized = _MULTISPACE_RE.sub(" ", normalized).strip()
    return normalized


def compute_wer(reference: str, hypothesis: str) -> float:
    """Compute word error rate after rule-based Vietnamese normalization."""
    ref_words = normalize_vietnamese_text(reference).split()
    hyp_words = normalize_vietnamese_text(hypothesis).split()

    if not ref_words:
        return 0.0 if not hyp_words else 1.0

    # Levenshtein distance at word level
    prev = list(range(len(hyp_words) + 1))
    for i, r_word in enumerate(ref_words, start=1):
        curr = [i] + [0] * len(hyp_words)
        for j, h_word in enumerate(hyp_words, start=1):
            cost = 0 if r_word == h_word else 1
            curr[j] = min(
                prev[j] + 1,        # deletion
                curr[j - 1] + 1,    # insertion
                prev[j - 1] + cost, # substitution
            )
        prev = curr
    return prev[-1] / len(ref_words)


def is_punctuation_or_case_only_change(asr_text: str, llm_text: str) -> bool:
    """Return True when LLM only changed punctuation, casing, or whitespace."""
    return normalize_vietnamese_text(asr_text) == normalize_vietnamese_text(llm_text)


def resolve_correct_verdict_text(asr_text: str, llm_text: str | None) -> str:
    """Apply the v3 rule for the 'Đúng' button.

    If LLM only modified punctuation/casing relative to ASR, keep the LLM line
    (with proper punctuation/casing). Otherwise keep the raw ASR line.
    """
    if llm_text and is_punctuation_or_case_only_change(asr_text, llm_text):
        return llm_text
    return asr_text
