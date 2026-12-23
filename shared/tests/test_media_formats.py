"""Unit tests for supported audio/video registry and ffmpeg command builders."""

import pytest
from vn_voice_shared.contracts import (
    AUDIO_EXTENSIONS,
    VIDEO_EXTENSIONS,
    build_ffmpeg_16k_cmd,
    build_ffmpeg_extract_audio_cmd,
    classify_media_kind,
    is_supported_media,
)


@pytest.mark.parametrize("ext", sorted(AUDIO_EXTENSIONS))
def test_audio_extensions_supported_and_classified(ext: str) -> None:
    name = f"sample{ext}"
    assert is_supported_media(name) is True
    assert is_supported_media(name.upper()) is True
    assert classify_media_kind(name) == "audio"


@pytest.mark.parametrize("ext", sorted(VIDEO_EXTENSIONS))
def test_video_extensions_supported_and_classified(ext: str) -> None:
    name = f"recording{ext}"
    assert is_supported_media(name) is True
    assert is_supported_media(name.upper()) is True
    assert classify_media_kind(name) == "video"


@pytest.mark.parametrize(
    "bad_name",
    [
        ".hidden.wav",
        "upload.wav.part",
        "copy.mp4.tmp",
        "notes.txt",
        "archive.zip",
        "script.exe",
        "",
    ],
)
def test_rejects_hidden_temp_and_unsupported_files(bad_name: str) -> None:
    assert is_supported_media(bad_name) is False
    with pytest.raises(ValueError):
        classify_media_kind(bad_name)


def test_ffmpeg_extract_audio_drops_video_track() -> None:
    cmd = build_ffmpeg_extract_audio_cmd("/in/call.mp4", "/out/archival.flac")
    assert cmd[0] == "ffmpeg"
    assert "-vn" in cmd
    assert "-c:a" in cmd and "flac" in cmd
    assert cmd[-1] == "/out/archival.flac"


def test_ffmpeg_16k_mono_and_stereo_split_commands() -> None:
    mono = build_ffmpeg_16k_cmd("/in/sample.mp3", ["/out/16k.wav"], channels=1)
    assert "-vn" in mono
    assert "-ac" in mono and "1" in mono
    assert "pcm_s16le" in mono
    assert "16000" in mono

    stereo = build_ffmpeg_16k_cmd(
        "/in/call.wav", ["/out/ch0_16k.wav", "/out/ch1_16k.wav"], channels=2
    )
    assert "-vn" in stereo
    assert "-filter_complex" in stereo
    assert "channelsplit=channel_layout=stereo[left][right]" in stereo
    assert "/out/ch0_16k.wav" in stereo
    assert "/out/ch1_16k.wav" in stereo
