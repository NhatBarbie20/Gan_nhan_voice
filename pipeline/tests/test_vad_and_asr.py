"""Unit tests for CPU Silero VAD ONNX adapter and Thinklabs STT v1 adapter."""

from __future__ import annotations

import io
import math
import struct
import wave
from pathlib import Path

import httpx
from vn_voice_shared.contracts import VadParams
from voice_pipeline.adapters import (
    SileroVadAdapter,
    ThinklabsSttAdapter,
    compute_channel_correlation,
    segment_speech_probs,
    slice_wav_bytes,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
VAD_MODEL_PATH = REPO_ROOT / "models" / "vad" / "silero_vad.onnx"


def _make_sine_wav(path: Path, duration_s: float = 0.6, sr: int = 16000) -> Path:
    n_frames = int(duration_s * sr)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n_frames):
            val = int(10000 * math.sin(2 * math.pi * 440 * i / sr))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return path


def test_segment_speech_probs_cuts_merges_splits_and_pads() -> None:
    frame_ms = 32.0
    params = VadParams(
        min_silence_ms=300,
        min_speech_s=3.0,
        max_speech_s=15.0,
        hard_max_s=20.0,
        pad_ms=150,
        merge_short_s=1.0,
        merge_gap_ms=300,
    )
    # 1.2s speech -> 0.2s gap (merged) -> 0.5s short speech -> 0.5s silence -> 1.2s speech
    probs = (
        [0.9] * 38
        + [0.1] * 6
        + [0.9] * 16
        + [0.1] * 16
        + [0.9] * 38
    )
    total_ms = int(len(probs) * frame_ms)
    segs = segment_speech_probs(probs, frame_ms=frame_ms, total_ms=total_ms, params=params)
    assert len(segs) == 2
    assert segs[0]["start_ms"] == 0
    assert segs[0]["vad_start_ms"] == 0
    assert segs[1]["end_ms"] == total_ms
    for i in range(len(segs) - 1):
        assert segs[i]["end_ms"] <= segs[i + 1]["start_ms"]

    # Adjacent segments whose ±pad_ms collides must split at midpoint (zero overlap)
    tight_probs = [0.9] * 25 + [0.1] * 10 + [0.9] * 25
    tight_segs = segment_speech_probs(
        tight_probs,
        frame_ms=frame_ms,
        total_ms=int(len(tight_probs) * frame_ms),
        params=VadParams(min_silence_ms=250, pad_ms=250, merge_short_s=0.1, min_speech_ms=200),
    )
    assert len(tight_segs) == 2
    assert tight_segs[0]["end_ms"] == tight_segs[1]["start_ms"]

    # Long continuous speech (25s) must split into segments <= max_speech_s + pad with zero overlap
    long_probs = [0.9] * 400 + [0.1] + [0.9] * 400
    long_total = int(len(long_probs) * frame_ms)
    long_segs = segment_speech_probs(
        long_probs, frame_ms=frame_ms, total_ms=long_total, params=params
    )
    assert len(long_segs) >= 2
    for i, seg in enumerate(long_segs):
        assert (seg["vad_end_ms"] - seg["vad_start_ms"]) <= 15_500
        if i + 1 < len(long_segs):
            assert seg["end_ms"] <= long_segs[i + 1]["start_ms"]


def test_compute_channel_correlation_distinguishes_dual_mono_and_independent(
    tmp_path: Path,
) -> None:
    def _write_tone(path: Path, freq: float, phase: float = 0.0) -> Path:
        sr = 16000
        n = int(0.5 * sr)
        with wave.open(str(path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            frames = bytearray()
            for i in range(n):
                val = int(10000 * math.sin(2 * math.pi * freq * i / sr + phase))
                frames.extend(struct.pack("<h", val))
            wf.writeframes(bytes(frames))
        return path

    a = _write_tone(tmp_path / "a.wav", 440.0)
    a_dup = _write_tone(tmp_path / "a_dup.wav", 440.0, phase=0.05)
    b = _write_tone(tmp_path / "b.wav", 660.0)

    assert compute_channel_correlation(a, a_dup) > 0.95
    assert compute_channel_correlation(a, b) < 0.2


def test_silero_vad_onnx_runs_on_cpu(tmp_path: Path) -> None:
    assert VAD_MODEL_PATH.exists(), f"Missing pre-downloaded VAD model at {VAD_MODEL_PATH}"
    wav_path = _make_sine_wav(tmp_path / "tone.wav", duration_s=0.6)
    adapter = SileroVadAdapter(VAD_MODEL_PATH)
    segs = adapter.run_on_wav(wav_path)
    # Pure sine wave should produce a valid list without crashing ONNX Runtime
    assert isinstance(segs, list)


def test_slice_wav_bytes_and_thinklabs_batch_adapter(tmp_path: Path) -> None:
    wav_path = _make_sine_wav(tmp_path / "src.wav", duration_s=1.0)
    sliced = slice_wav_bytes(wav_path, 100, 600)
    with wave.open(io.BytesIO(sliced), "rb") as wf:
        assert wf.getframerate() == 16000
        assert wf.getnchannels() == 1
        assert abs((wf.getnframes() / wf.getframerate()) - 0.5) < 0.01

    seen_headers: list[str] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(request.headers.get("X-API-Key", ""))
        assert request.url.path == "/voice/stt/v1/transcribe-batch"
        return httpx.Response(
            200,
            json={
                "results": [
                    {"text": "XIN CHÀO BÁC SĨ", "duration": 0.5},
                    {"text": "TÔI BỊ ĐAU ĐẦU", "duration": 0.5},
                ],
                "proc_ms": 120.0,
            },
        )

    adapter = ThinklabsSttAdapter(
        base_url="https://example.local/voice",
        api_key="test-key-only",
        batch_size=16,
        transport=httpx.MockTransport(_handler),
    )
    out = adapter.transcribe_batch([("s0.wav", sliced), ("s1.wav", sliced)])
    assert seen_headers == ["test-key-only"]
    assert [r["text"] for r in out] == ["XIN CHÀO BÁC SĨ", "TÔI BỊ ĐAU ĐẦU"]
