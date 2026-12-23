"""Unit tests for FfmpegNormalizeAdapter (mono, stereo, and video extract-only)."""

import json
import subprocess
from pathlib import Path

from vn_voice_shared.contracts import PipelineInput
from voice_pipeline.adapters import FfmpegNormalizeAdapter


def _make_fake_runner(recorded: list[list[str]], channels: int = 1, codec: str = "aac"):
    def _runner(cmd: list[str]) -> subprocess.CompletedProcess[str]:
        recorded.append(cmd)
        if cmd[0] == "ffprobe":
            stdout = json.dumps(
                {
                    "format": {"duration": "123.45"},
                    "streams": [
                        {
                            "codec_type": "audio",
                            "codec_name": codec,
                            "sample_rate": "48000",
                            "channels": channels,
                        }
                    ],
                }
            )
            return subprocess.CompletedProcess(cmd, 0, stdout=stdout, stderr="")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    return _runner


def test_normalize_mp3_mono(tmp_path: Path) -> None:
    recorded: list[list[str]] = []
    adapter = FfmpegNormalizeAdapter(
        work_dir=tmp_path, runner=_make_fake_runner(recorded, 1, "mp3")
    )
    payload = PipelineInput(
        audio_id="aud_mp3",
        uri_original="/incoming/sample.mp3",
        uri_16k=[],
        channels=1,
    )
    result = adapter.run(payload)

    assert result["media_kind"] == "audio"
    assert result["keep_video"] is False
    assert result["archival_audio_path"] is None
    assert len(result["wav_16k_paths"]) == 1
    assert result["duration_s"] == 123.45
    assert result["codec"] == "mp3"
    assert recorded[0][0] == "ffmpeg" and "-vn" in recorded[0]
    assert recorded[1][0] == "ffprobe"


def test_normalize_wav_stereo_splits_channels(tmp_path: Path) -> None:
    recorded: list[list[str]] = []
    adapter = FfmpegNormalizeAdapter(
        work_dir=tmp_path, runner=_make_fake_runner(recorded, 2, "pcm_s16le")
    )
    payload = PipelineInput(
        audio_id="aud_stereo",
        uri_original="/incoming/call.wav",
        uri_16k=[],
        channels=2,
    )
    result = adapter.run(payload)

    assert result["media_kind"] == "audio"
    assert len(result["wav_16k_paths"]) == 2
    assert "channelsplit=channel_layout=stereo[left][right]" in recorded[0]


def test_normalize_mp4_extracts_archival_flac_and_drops_video(tmp_path: Path) -> None:
    recorded: list[list[str]] = []
    adapter = FfmpegNormalizeAdapter(
        work_dir=tmp_path, runner=_make_fake_runner(recorded, 1, "aac")
    )
    payload = PipelineInput(
        audio_id="aud_video",
        uri_original="/incoming/consult.mp4",
        uri_16k=[],
        channels=1,
    )
    result = adapter.run(payload)

    assert result["media_kind"] == "video"
    assert result["keep_video"] is False
    assert result["archival_audio_path"] is not None
    assert result["archival_audio_path"].endswith("original_audio.flac")
    # First cmd extracts archival flac (-vn), second converts flac -> 16k wav, third probes
    assert recorded[0][0] == "ffmpeg" and "-vn" in recorded[0] and "flac" in recorded[0]
    assert recorded[1][0] == "ffmpeg" and recorded[1][3] == result["archival_audio_path"]
    assert recorded[2][0] == "ffprobe"
