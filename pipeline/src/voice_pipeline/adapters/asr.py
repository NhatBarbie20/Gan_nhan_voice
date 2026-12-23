"""Thinklabs STT v1 HTTP adapter (batch WAV transcription via X-API-Key)."""

from __future__ import annotations

import io
import wave
from pathlib import Path
from typing import Any

import httpx

from voice_pipeline.adapters.base import AsrAdapter

DEFAULT_MODEL_VERSION = "thinklabs-stt-v1/gipformer-65M-rnnt"


def slice_wav_bytes(wav_path: str | Path, start_ms: int, end_ms: int) -> bytes:
    """Slice a PCM16 WAV segment in memory into a valid WAV byte payload (zero ffmpeg spawn)."""
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        total_frames = wf.getnframes()

        start_frame = max(0, min(total_frames, int(round(start_ms * sr / 1000.0))))
        end_frame = max(start_frame, min(total_frames, int(round(end_ms * sr / 1000.0))))
        wf.setpos(start_frame)
        frames = wf.readframes(end_frame - start_frame)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(channels)
        out.setsampwidth(width)
        out.setframerate(sr)
        out.writeframes(frames)
    return buf.getvalue()


class ThinklabsSttAdapter(AsrAdapter):
    """Client adapter for Thinklabs STT v1 (/stt/v1/transcribe-batch)."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        batch_size: int = 32,
        timeout_s: float = 60.0,
        model_version: str = DEFAULT_MODEL_VERSION,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.batch_size = max(1, min(64, batch_size))
        self.timeout_s = timeout_s
        self.model_version = model_version
        self._transport = transport

    def check_health(self) -> dict[str, Any]:
        with httpx.Client(timeout=10.0, transport=self._transport) as client:
            resp = client.get(f"{self.base_url}/stt/v1/health")
            resp.raise_for_status()
            return dict(resp.json())

    def transcribe_batch(self, slices: list[tuple[str, bytes]]) -> list[dict[str, Any]]:
        """Transcribe ordered (filename, wav_bytes) items using /stt/v1/transcribe-batch."""
        if not slices:
            return []
        if not self.api_key:
            raise RuntimeError("VOICE_API_KEY is not configured.")

        headers = {"X-API-Key": self.api_key}
        results: list[dict[str, Any]] = []
        with httpx.Client(timeout=self.timeout_s, transport=self._transport) as client:
            for offset in range(0, len(slices), self.batch_size):
                chunk = slices[offset : offset + self.batch_size]
                files = [("files", (name, data, "audio/wav")) for name, data in chunk]
                resp = client.post(
                    f"{self.base_url}/stt/v1/transcribe-batch",
                    headers=headers,
                    files=files,
                )
                resp.raise_for_status()
                body = resp.json()
                batch_results = body.get("results", [])
                if len(batch_results) != len(chunk):
                    raise RuntimeError(
                        f"STT batch size mismatch: sent {len(chunk)}, got {len(batch_results)}"
                    )
                for item in batch_results:
                    results.append(
                        {
                            "text": str(item.get("text", "")).strip(),
                            "duration": float(item.get("duration", 0.0)),
                            "model_version": self.model_version,
                        }
                    )
        return results

    def run(self, payload: Any, segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
        slices: list[tuple[str, bytes]] = []
        for idx, seg in enumerate(segments):
            ch = int(seg.get("channel", 0))
            wav_uri = payload.uri_16k[ch]
            data = slice_wav_bytes(wav_uri, int(seg["start_ms"]), int(seg["end_ms"]))
            slices.append((f"seg_{idx:04d}.wav", data))
        return self.transcribe_batch(slices)
