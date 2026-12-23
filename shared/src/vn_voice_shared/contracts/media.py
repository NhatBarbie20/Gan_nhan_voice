"""Supported audio/video formats and ffmpeg command builders (extract-only video mode)."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

MediaKind = Literal["audio", "video"]

AUDIO_EXTENSIONS: frozenset[str] = frozenset(
    {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wma", ".amr", ".aiff"}
)
VIDEO_EXTENSIONS: frozenset[str] = frozenset(
    {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".ts", ".3gp"}
)
SUPPORTED_MEDIA_EXTENSIONS: frozenset[str] = AUDIO_EXTENSIONS | VIDEO_EXTENSIONS

IGNORED_TEMP_SUFFIXES: frozenset[str] = frozenset(
    {".part", ".tmp", ".crdownload", ".partial"}
)


def is_supported_media(path: str | Path) -> bool:
    """Return True when filename is a non-hidden, non-temp supported audio/video file."""
    p = Path(path)
    name = p.name
    if not name or name.startswith("."):
        return False
    suffix = p.suffix.lower()
    if suffix in IGNORED_TEMP_SUFFIXES:
        return False
    return suffix in SUPPORTED_MEDIA_EXTENSIONS


def classify_media_kind(path: str | Path) -> MediaKind:
    """Classify a supported file path as 'audio' or 'video'."""
    p = Path(path)
    if not is_supported_media(p):
        raise ValueError(f"Unsupported media file: {p.name}")
    suffix = p.suffix.lower()
    if suffix in VIDEO_EXTENSIONS:
        return "video"
    return "audio"


def build_ffmpeg_extract_audio_cmd(input_path: str, output_flac_path: str) -> list[str]:
    """Build ffmpeg command to extract lossless archival audio (for TTS) and drop video (-vn)."""
    return [
        "ffmpeg",
        "-y",
        "-i",
        input_path,
        "-vn",
        "-c:a",
        "flac",
        output_flac_path,
    ]


def build_ffmpeg_16k_cmd(
    input_path: str,
    output_paths: list[str],
    channels: int = 1,
) -> list[str]:
    """Build ffmpeg command producing 16 kHz PCM16 mono or split-channel stereo WAVs."""
    if not output_paths:
        raise ValueError("output_paths must contain at least one destination path")
    if channels == 2 and len(output_paths) == 2:
        return [
            "ffmpeg",
            "-y",
            "-i",
            input_path,
            "-vn",
            "-filter_complex",
            "channelsplit=channel_layout=stereo[left][right]",
            "-map",
            "[left]",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            output_paths[0],
            "-map",
            "[right]",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            output_paths[1],
        ]
    return [
        "ffmpeg",
        "-y",
        "-i",
        input_path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        output_paths[0],
    ]
