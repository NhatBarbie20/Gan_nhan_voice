"""Shared Pydantic v2 contracts for the 6-step AI pipeline."""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

SegmentPriority = Literal["red", "yellow", "green"]
PipelineStep = Literal["normalize", "vad", "diarization", "asr", "llm", "classify"]
SegmentStatus = Literal[
    "pending", "todo", "editing", "in_review", "accepted", "approved", "discarded"
]
AlignedBy = Literal["asr", "forced", "manual"]


class VadParams(BaseModel):
    min_silence_ms: int = 300
    min_speech_s: float = 3.0
    max_speech_s: float = 15.0
    hard_max_s: float = 20.0
    pad_ms: int = 150
    merge_short_s: float = 1.0
    merge_gap_ms: int = 300
    threshold: float = 0.5
    neg_threshold: float = 0.35
    min_speech_ms: int = 250
    channel_mode: Literal["auto", "mono", "split"] = "auto"
    stereo_corr_threshold: float = 0.85


class DiarParams(BaseModel):
    enabled: bool = True


class AsrParams(BaseModel):
    model_name: str = "asr-stub-int8"
    cpu_threads: int = 8


class LlmParams(BaseModel):
    enabled: bool = True
    max_wer_drift: float = 0.15


class PipelineParams(BaseModel):
    vad: VadParams = Field(default_factory=VadParams)
    diar: DiarParams = Field(default_factory=DiarParams)
    asr: AsrParams = Field(default_factory=AsrParams)
    llm: LlmParams = Field(default_factory=LlmParams)


class PipelineInput(BaseModel):
    audio_id: str
    uri_original: str
    uri_16k: list[str]
    channels: int = 1
    params: PipelineParams = Field(default_factory=PipelineParams)


class WordTiming(BaseModel):
    w: str
    s: float = Field(ge=0.0)
    e: float = Field(ge=0.0)
    p: float = Field(ge=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_span(self) -> "WordTiming":
        if self.e < self.s:
            raise ValueError("Word end time must be >= start time")
        return self


class AsrOutput(BaseModel):
    text: str
    words: list[WordTiming]
    aligned_by: AlignedBy = "asr"
    model_version: str


class LlmOutput(BaseModel):
    text: str
    text_spoken: str
    rejected: bool = False
    wer_vs_asr: float = Field(default=0.0, ge=0.0)
    model_version: str


class SegmentPipelineResult(BaseModel):
    channel: int = Field(ge=0)
    speaker_local: str
    overlap: bool = False
    vad_start_ms: int = Field(ge=0)
    vad_end_ms: int = Field(ge=0)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    asr: AsrOutput
    llm: LlmOutput
    priority: SegmentPriority
    snr_db: float

    @model_validator(mode="after")
    def validate_bounds(self) -> "SegmentPipelineResult":
        if self.vad_end_ms < self.vad_start_ms:
            raise ValueError("vad_end_ms must be >= vad_start_ms")
        if self.end_ms < self.start_ms:
            raise ValueError("end_ms must be >= start_ms")
        return self


class OverlapRegionResult(BaseModel):
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    speakers: list[str] = Field(min_length=2)

    @model_validator(mode="after")
    def validate_span(self) -> "OverlapRegionResult":
        if self.end_ms < self.start_ms:
            raise ValueError("overlap end_ms must be >= start_ms")
        return self


class PipelineOutput(BaseModel):
    audio_id: str
    duration_s: float = Field(gt=0.0)
    sample_rate: int = Field(gt=0)
    channels: int = Field(ge=1)
    snr_db: float
    uri_16k: list[str] = Field(min_length=1)
    peaks_uri: str
    segments: list[SegmentPipelineResult]
    overlap_regions: list[OverlapRegionResult] = Field(default_factory=list)
