# Hợp đồng Adapter Pipeline 6 bước

Mọi model AI cục bộ được gọi qua interface cố định (xem `shared/src/vn_voice_shared/contracts/pipeline.py` và `pipeline/src/voice_pipeline/adapters/base.py`), đảm bảo thay model không phải sửa Backend.

## 1. Input (`PipelineInput`)

```json
{
  "audio_id": "aud_0042",
  "uri_original": "s3://audio/aud_0042/original.wav",
  "uri_16k": ["s3://audio/aud_0042/ch0_16k.wav"],
  "channels": 1,
  "params": {
    "vad": { "min_silence_ms": 300, "min_speech_s": 3, "max_speech_s": 15, "hard_max_s": 20, "pad_ms": 150, "merge_short_s": 1.0, "merge_gap_ms": 300 },
    "diar": { "enabled": true },
    "asr": { "model_name": "faster-whisper-large-v3-turbo-int8", "cpu_threads": 8 },
    "llm": { "enabled": true, "max_wer_drift": 0.15 }
  }
}
```

## 2. Output (`PipelineOutput`)

File mẫu đầy đủ nằm tại [sample-pipeline-output.json](sample-pipeline-output.json). Mỗi đoạn chứa:
- `channel`, `speaker_local` (`SPK_1` / `kênh 0`…), `overlap`
- `vad_start_ms`, `vad_end_ms` (biên gốc cho RTTM)
- `start_ms`, `end_ms` (biên đã đệm cho audio STT/TTS)
- `asr`: `{ text, words: [{ w, s, e, p }], model_version }`
- `llm`: `{ text, text_spoken, rejected, wer_vs_asr, model_version }`
- `priority`: `red` | `yellow` | `green`
- `snr_db`

Cấp file chứa `overlap_regions: [{ start_ms, end_ms, speakers: ["SPK_1", "SPK_2"] }]`, `duration_s`, `sample_rate`, `peaks_uri`.

## 3. Phân tuyến Queue Celery

| Queue | Steps | Lý do |
|---|---|---|
| `cpu` | `normalize`, `vad`, `asr`, `classify` | Không chiếm GPU; scale theo số nhân CPU |
| `gpu` | `diarization`, `llm` | Dùng chung máy chủ GPU cục bộ của team |

## 4. Định dạng đầu vào & Chế độ Video Extract-only (`vn_voice_shared.contracts.media`)

- **Audio**: `.wav`, `.mp3`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`, `.wma`, `.amr`, `.aiff`
- **Video (Extract-only)**: `.mp4`, `.mov`, `.mkv`, `.webm`, `.avi`, `.m4v`, `.ts`, `.3gp`
- Bước `normalize` (`FfmpegNormalizeAdapter`) dùng `ffmpeg -vn` để **tách audio gốc lossless (FLAC cho TTS v1.1)** + **WAV 16 kHz mono/stereo (cho VAD/ASR)** + peaks JSON; **không copy nhân đôi file video nặng vào bucket `audio`**.
- Tự động bỏ qua file ẩn (`.`), file tạm (`.part`, `.tmp`, `.crdownload`, `.partial`) và file rỗng `0 byte`.
- **Quy tắc dữ liệu ASR (`Gipformer / Zipformer / RNN-T`, `Thinklabs STT v1`):** *sweetspot* **`4–15 giây`**, chấp nhận noise tự nhiên và nhiều người nói (chỉ bỏ `"không nghe rõ"` / PII) — xem chi tiết tại [../data/export-schema-and-training-guide.md](../data/export-schema-and-training-guide.md).

## 5. Hợp đồng bộ chuẩn hóa văn bản tiếng Việt (`vn_voice_shared.text_norm`)
- Chuyển Unicode về **NFC**, lowercase, bỏ dấu câu, gộp khoảng trắng thừa.
- *(Sprint 2)* Đổi số, ngày (`15/3` → `mười lăm tháng ba`), giờ, đơn vị, phần trăm sang dạng đọc chuẩn.
- Dùng chung cho: guardrail LLM 15% WER, `asr_judgements.wer_vs_final`, diff đọc ở màn Duyệt, và quy tắc nút **Đúng**.
