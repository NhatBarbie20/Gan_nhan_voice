"""FFmpeg normalize adapter supporting audio and extract-only video inputs."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

from vn_voice_shared.contracts import (
    PipelineInput,
    build_ffmpeg_16k_cmd,
    build_ffmpeg_extract_audio_cmd,
    classify_media_kind,
)

from voice_pipeline.adapters.base import NormalizeAdapter

CommandRunner = Callable[[list[str]], subprocess.CompletedProcess[str]]


def _default_runner(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=True, capture_output=True, text=True)


class FfmpegNormalizeAdapter(NormalizeAdapter):
    """Probes media metadata and extracts normalized audio artifacts (video extract-only)."""

    def __init__(
        self,
        work_dir: str | Path = "/tmp/voicelabel_work",
        runner: CommandRunner | None = None,
        dry_run: bool = False,
    ) -> None:
        self.work_dir = Path(work_dir)
        self._runner = runner or _default_runner
        self.dry_run = dry_run

    def probe_media(self, input_path: str) -> dict[str, Any]:
        cmd = [
            "ffprobe",
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-of",
            "json",
            input_path,
        ]
        if self.dry_run:
            return {
                "duration_s": 0.0,
                "sample_rate": 16000,
                "channels": 1,
                "codec": "unknown",
                "probe_cmd": cmd,
            }

        proc = self._runner(cmd)
        data = json.loads(proc.stdout or "{}")
        streams = data.get("streams", [])
        audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), {})
        fmt = data.get("format", {})
        return {
            "duration_s": float(fmt.get("duration") or audio_stream.get("duration") or 0.0),
            "sample_rate": int(audio_stream.get("sample_rate") or 16000),
            "channels": int(audio_stream.get("channels") or 1),
            "codec": str(audio_stream.get("codec_name") or "unknown"),
        }

    def run(self, payload: PipelineInput) -> dict[str, Any]:
        media_kind = classify_media_kind(payload.uri_original)
        out_dir = self.work_dir / payload.audio_id
        commands: list[list[str]] = []

        archival_audio_path: str | None = None
        if media_kind == "video":
            archival_audio_path = str(out_dir / "original_audio.flac")
            extract_cmd = build_ffmpeg_extract_audio_cmd(
                payload.uri_original, archival_audio_path
            )
            commands.append(extract_cmd)
            if not self.dry_run:
                out_dir.mkdir(parents=True, exist_ok=True)
                self._runner(extract_cmd)

        if payload.channels == 2:
            wav_16k_paths = [str(out_dir / "ch0_16k.wav"), str(out_dir / "ch1_16k.wav")]
        else:
            wav_16k_paths = [str(out_dir / "16k.wav")]

        source_for_16k = archival_audio_path or payload.uri_original
        convert_cmd = build_ffmpeg_16k_cmd(
            source_for_16k, wav_16k_paths, channels=payload.channels
        )
        commands.append(convert_cmd)
        if not self.dry_run:
            out_dir.mkdir(parents=True, exist_ok=True)
            self._runner(convert_cmd)

        meta = self.probe_media(payload.uri_original)
        return {
            "audio_id": payload.audio_id,
            "media_kind": media_kind,
            "keep_video": False,
            "archival_audio_path": archival_audio_path,
            "wav_16k_paths": wav_16k_paths,
            "peaks_path": str(out_dir / "peaks.json"),
            "duration_s": meta["duration_s"],
            "sample_rate": meta["sample_rate"],
            "channels": payload.channels,
            "codec": meta["codec"],
            "commands": commands,
        }
