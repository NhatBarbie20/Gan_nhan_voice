"""Download official Silero VAD ONNX weights (2.2 MB, MIT license) for offline CPU use."""

from __future__ import annotations

from pathlib import Path

import httpx

MODEL_URL = "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx"
DEFAULT_DEST = Path(__file__).resolve().parents[2] / "models" / "vad" / "silero_vad.onnx"


def download_silero_vad(dest: Path = DEFAULT_DEST) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1_000_000:
        print(f"[silero-vad] Already present: {dest} ({dest.stat().st_size} bytes)")
        return dest

    print(f"[silero-vad] Downloading {MODEL_URL} -> {dest}")
    with httpx.Client(follow_redirects=True, timeout=60.0) as client:
        resp = client.get(MODEL_URL)
        resp.raise_for_status()
        dest.write_bytes(resp.content)
    print(f"[silero-vad] Saved {dest} ({dest.stat().st_size} bytes)")
    return dest


if __name__ == "__main__":
    download_silero_vad()
