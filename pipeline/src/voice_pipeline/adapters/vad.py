"""CPU Silero VAD adapter using ONNX Runtime + NumPy (zero PyTorch dependency)."""

from __future__ import annotations

import threading
import wave
from pathlib import Path
from typing import Any

import numpy as np
from vn_voice_shared.contracts import PipelineInput, VadParams

from voice_pipeline.adapters.base import VadAdapter

SAMPLE_RATE = 16000
WINDOW_SAMPLES = 512  # 32 ms per frame at 16 kHz
CONTEXT_SAMPLES = 64  # Required by Silero VAD v5 ONNX

_SESSION_CACHE_LOCK = threading.Lock()
_SESSION_CACHE: dict[str, tuple[Any, list[str], bool]] = {}


def load_pcm16_mono_float32(wav_path: Path) -> tuple[np.ndarray, int]:
    """Load a PCM16 WAV file into mono float32 samples normalized to [-1, 1]."""
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if width != 2:
        raise ValueError(f"Expected PCM16 WAV (2 bytes/sample), got {width} bytes: {wav_path}")
    if n_frames == 0:
        return np.zeros(0, dtype=np.float32), sr

    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    return pcm, sr


def compute_audio_metrics(samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> dict[str, float]:
    """Compute lightweight CPU audio quality metrics (SNR, RMS/peak dBFS, clipping ratio).

    Uses 20 ms frame energy percentiles (p90 / p10) for speech-to-noise estimation so
    downstream ASR/TTS filtering can select clean segments without external GPU models.
    """
    if samples.size == 0:
        return {"snr_db": 0.0, "rms_dbfs": -96.0, "peak_dbfs": -96.0, "clipping_ratio": 0.0}

    x = np.asarray(samples, dtype=np.float32)
    abs_x = np.abs(x)
    peak = float(np.max(abs_x))
    rms = float(np.sqrt(np.mean(x * x)))
    clipping_ratio = float(np.mean(abs_x >= 0.99))

    eps = 1e-10
    rms_dbfs = round(max(-96.0, 20.0 * float(np.log10(max(rms, eps)))), 2)
    peak_dbfs = round(max(-96.0, 20.0 * float(np.log10(max(peak, eps)))), 2)

    frame_len = max(1, int(round(sample_rate * 0.02)))  # 20 ms frames
    n_frames = x.size // frame_len
    if n_frames >= 3:
        trimmed = x[: n_frames * frame_len].reshape(n_frames, frame_len)
        powers = np.mean(trimmed * trimmed, axis=1)
        p90 = float(np.percentile(powers, 90))
        p10 = float(np.percentile(powers, 10))
        snr_db = 10.0 * float(np.log10(max(p90, eps) / max(p10, eps))) if p90 > eps else 0.0
    else:
        snr_db = 0.0

    snr_db = round(max(0.0, min(60.0, snr_db)), 2)
    return {
        "snr_db": snr_db,
        "rms_dbfs": rms_dbfs,
        "peak_dbfs": peak_dbfs,
        "clipping_ratio": round(clipping_ratio, 5),
    }


def compute_channel_correlation(wav_a: Path, wav_b: Path) -> float:
    """Return absolute Pearson correlation (0..1) between two mono PCM16 WAV tracks.

    Used to detect dual-mono stereo recordings (L ≈ R) where splitting channels would
    duplicate the same speaker and produce 100% overlapping VAD segments.
    """
    a, _sr_a = load_pcm16_mono_float32(wav_a)
    b, _sr_b = load_pcm16_mono_float32(wav_b)
    n = min(a.size, b.size)
    if n == 0:
        return 0.0
    a = a[:n]
    b = b[:n]
    std_a = float(np.std(a))
    std_b = float(np.std(b))
    if std_a == 0.0 and std_b == 0.0:
        return 1.0
    if std_a == 0.0 or std_b == 0.0:
        return 0.0
    corr = float(np.corrcoef(a, b)[0, 1])
    if np.isnan(corr):
        return 0.0
    return abs(corr)


def segment_speech_probs(
    probs: list[float],
    frame_ms: float,
    total_ms: int,
    params: VadParams | None = None,
    threshold: float | None = None,
    neg_threshold: float | None = None,
) -> list[dict[str, int]]:
    """Apply v3/v1.0 VAD segmentation rules to per-frame speech probabilities.

    Rules:
    - Hysteresis onset >= threshold, offset < neg_threshold lasting >= min_silence_ms (300 ms).
    - Merge short segments (< merge_short_s) into neighbor when gap < merge_gap_ms (300 ms).
    - Split segments exceeding max_speech_s (15 s target; hard_max_s = 20 s) at lowest-prob frame.
    - Drop blips shorter than min_speech_ms (250 ms default).
    - Return raw `vad_start_ms/vad_end_ms` plus padded `start_ms/end_ms` (±pad_ms clamped),
      resolving any adjacent padding/split overlap using the Silero midpoint rule.
    """
    cfg = params or VadParams()
    eff_threshold = cfg.threshold if threshold is None else threshold
    eff_neg = cfg.neg_threshold if neg_threshold is None else neg_threshold
    if not probs or total_ms <= 0:
        return []

    min_silence_frames = max(1, int(round(cfg.min_silence_ms / frame_ms)))
    raw_spans: list[list[int]] = []
    in_speech = False
    speech_start = 0
    silence_count = 0

    for idx, prob in enumerate(probs):
        if not in_speech:
            if prob >= eff_threshold:
                in_speech = True
                speech_start = idx
                silence_count = 0
        else:
            if prob < eff_neg:
                silence_count += 1
                if silence_count >= min_silence_frames:
                    speech_end = idx - silence_count + 1
                    raw_spans.append([speech_start, max(speech_start + 1, speech_end)])
                    in_speech = False
                    silence_count = 0
            else:
                silence_count = 0

    if in_speech:
        raw_spans.append([speech_start, len(probs)])

    if not raw_spans:
        return []

    # Merge short segments (< merge_short_s) into adjacent segment when gap < merge_gap_ms
    merge_short_frames = int(round(cfg.merge_short_s * 1000.0 / frame_ms))
    merge_gap_frames = int(round(cfg.merge_gap_ms / frame_ms))
    merged: list[list[int]] = [raw_spans[0]]
    for start, end in raw_spans[1:]:
        prev_start, prev_end = merged[-1]
        gap = start - prev_end
        prev_len = prev_end - prev_start
        curr_len = end - start
        short_neighbor = prev_len < merge_short_frames or curr_len < merge_short_frames
        if gap < merge_gap_frames and short_neighbor:
            merged[-1] = [prev_start, end]
        else:
            merged.append([start, end])

    # Split overly long segments (> max_speech_s) at lowest probability inside [min, max]
    min_frames = max(1, int(round(cfg.min_speech_s * 1000.0 / frame_ms)))
    max_frames = max(min_frames + 1, int(round(cfg.max_speech_s * 1000.0 / frame_ms)))
    hard_max_frames = max(max_frames, int(round(cfg.hard_max_s * 1000.0 / frame_ms)))

    final_frames: list[tuple[int, int]] = []
    for start, end in merged:
        cur = start
        while (end - cur) > max_frames:
            search_lo = cur + min_frames
            search_hi = min(end - 1, cur + max_frames)
            if search_hi <= search_lo:
                split_at = min(end, cur + hard_max_frames)
            else:
                window = probs[search_lo : search_hi + 1]
                min_rel = int(np.argmin(window))
                split_at = search_lo + min_rel
                if split_at <= cur:
                    split_at = min(end, cur + max_frames)
            final_frames.append((cur, split_at))
            cur = split_at
        if end > cur:
            final_frames.append((cur, end))

    segments: list[dict[str, int]] = []
    for start_f, end_f in final_frames:
        vad_start_ms = max(0, min(total_ms, int(round(start_f * frame_ms))))
        vad_end_ms = max(vad_start_ms + 1, min(total_ms, int(round(end_f * frame_ms))))
        if vad_end_ms - vad_start_ms < cfg.min_speech_ms:
            # Drop ultra-tiny blips (< min_speech_ms) that survived merging
            continue
        start_ms = max(0, vad_start_ms - cfg.pad_ms)
        end_ms = min(total_ms, vad_end_ms + cfg.pad_ms)
        segments.append(
            {
                "vad_start_ms": vad_start_ms,
                "vad_end_ms": vad_end_ms,
                "start_ms": start_ms,
                "end_ms": end_ms,
            }
        )

    # Silero midpoint rule: prevent padding/split collisions between adjacent segments
    for i in range(len(segments) - 1):
        prev = segments[i]
        curr = segments[i + 1]
        if prev["end_ms"] > curr["start_ms"]:
            mid = (prev["vad_end_ms"] + curr["vad_start_ms"]) // 2
            mid = max(prev["start_ms"] + 1, min(curr["end_ms"] - 1, mid))
            prev["end_ms"] = mid
            curr["start_ms"] = mid
    return segments


class SileroVadAdapter(VadAdapter):
    """Offline CPU Silero VAD runner backed by ONNX Runtime."""

    def __init__(self, model_path: str | Path) -> None:
        self.model_path = Path(model_path)
        self._session: Any | None = None
        self._input_names: list[str] = []
        self._is_v5 = True

    def _ensure_session(self) -> Any:
        if self._session is not None:
            return self._session
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"Silero VAD ONNX model not found at {self.model_path}. "
                "Run: uv run python pipeline/scripts/download_silero_vad.py"
            )
        cache_key = str(self.model_path.resolve())
        with _SESSION_CACHE_LOCK:
            cached = _SESSION_CACHE.get(cache_key)
            if cached is None:
                import onnxruntime as ort

                opts = ort.SessionOptions()
                opts.inter_op_num_threads = 1
                opts.intra_op_num_threads = 1
                session = ort.InferenceSession(
                    cache_key, sess_options=opts, providers=["CPUExecutionProvider"]
                )
                input_names = [inp.name for inp in session.get_inputs()]
                is_v5 = "state" in input_names
                cached = (session, input_names, is_v5)
                _SESSION_CACHE[cache_key] = cached
        self._session, self._input_names, self._is_v5 = cached
        return self._session

    def predict_frame_probs(self, audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> list[float]:
        session = self._ensure_session()
        if sample_rate != SAMPLE_RATE:
            raise ValueError(f"SileroVadAdapter expects 16000 Hz audio, got {sample_rate} Hz")
        if audio.size == 0:
            return []

        sr_arr = np.array(sample_rate, dtype=np.int64)
        probs: list[float] = []

        if self._is_v5:
            state = np.zeros((2, 1, 128), dtype=np.float32)
            context = np.zeros((1, CONTEXT_SAMPLES), dtype=np.float32)
            for offset in range(0, audio.size, WINDOW_SAMPLES):
                chunk = audio[offset : offset + WINDOW_SAMPLES]
                if chunk.size < WINDOW_SAMPLES:
                    chunk = np.pad(chunk, (0, WINDOW_SAMPLES - chunk.size))
                inp = np.concatenate([context, chunk.reshape(1, -1)], axis=1)
                out, state = session.run(None, {"input": inp, "state": state, "sr": sr_arr})
                probs.append(float(np.squeeze(out)))
                context = inp[:, -CONTEXT_SAMPLES:]
        else:
            h = np.zeros((2, 1, 64), dtype=np.float32)
            c = np.zeros((2, 1, 64), dtype=np.float32)
            for offset in range(0, audio.size, WINDOW_SAMPLES):
                chunk = audio[offset : offset + WINDOW_SAMPLES]
                if chunk.size < WINDOW_SAMPLES:
                    chunk = np.pad(chunk, (0, WINDOW_SAMPLES - chunk.size))
                out, h, c = session.run(
                    None, {"input": chunk.reshape(1, -1), "h": h, "c": c, "sr": sr_arr}
                )
                probs.append(float(np.squeeze(out)))
        return probs

    def run_on_wav(
        self, wav_path: str | Path, params: VadParams | None = None
    ) -> list[dict[str, int]]:
        audio, sr = load_pcm16_mono_float32(Path(wav_path))
        total_ms = int(round(audio.size * 1000.0 / sr)) if sr > 0 else 0
        if total_ms == 0:
            return []
        probs = self.predict_frame_probs(audio, sample_rate=sr)
        frame_ms = WINDOW_SAMPLES * 1000.0 / SAMPLE_RATE
        return segment_speech_probs(probs, frame_ms=frame_ms, total_ms=total_ms, params=params)

    def run(self, payload: PipelineInput) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for ch, uri in enumerate(payload.uri_16k):
            segs = self.run_on_wav(uri, params=payload.params.vad)
            for seg in segs:
                results.append({"channel": ch, **seg})
        return results
