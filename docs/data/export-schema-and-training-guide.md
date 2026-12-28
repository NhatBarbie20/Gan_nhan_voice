# Hướng dẫn gói Dataset chuẩn (`master`) để huấn luyện ASR / TTS / Diarization / LLM

ThinkLabel Studio xuất **một gói ZIP chuẩn duy nhất (`format: "master"`)** cho mỗi snapshot — không cần chọn nhiều định dạng hay cấu hình thủ công trên giao diện. Từ cùng 1 file `dataset.csv` / `dataset.jsonl`, script Python khi train tự lọc `snr_db`, `end - start`, `tags`, `overlap`, cắt on-the-fly hoặc ghép đoạn theo *sweetspot* và chia `train/val/test` theo `audio_id`.

---

## 1. Thành phần trong gói ZIP chuẩn (`master`)

| File | Mục đích |
|---|---|
| `dataset.csv` | Bảng dữ liệu chính (UTF-8, `,`-delimited, có header, đủ **29 cột** dùng cho mọi tác vụ). Danh sách (`tags`, `error_types`) nối bằng `;`. |
| `dataset.jsonl` | Nội dung tương đương `dataset.csv` dạng JSON Lines (chỉ giữ 2 trường text gọn gàng: `asr_text` và `corrected_text` kèm `fixed: "yes"/"no"`). |
| `diarization.rttm` | Định dạng chuẩn `pyannote.metrics` (`SPEAKER <audio_id> 1 <offset> <duration> <NA> <NA> <speaker_id> <NA> <NA>`). |
| `evaluation.uem` | Phạm vi thời gian đánh giá của từng file audio (gồm cả file có vùng `discarded`). |
| `manifest.json` | Metadata tái lập: `schema_version`, `export_id`, `project_id`, `storage_mode: "manifest_only_offset_end"`, `split_strategy: "none"`, `totals`, `content_hashes`. |

**Quy tắc mặc định khi bấm Xuất Dataset chuẩn:**
- Xuất **toàn bộ đoạn đã chấm Đúng/Sai và đã nộp** (`approved`, `accepted`, `editing` có `asr_judgement`).
- Tự động loại tag **`"thông tin cá nhân"`** (PII).
- **Không** cắt/nhân đôi file WAV lẻ (chỉ xuất `start`/`end` trỏ về file nguồn).
- **Không** chia sẵn `train`/`val`/`test` (tự chia bằng Python theo `audio_id` để chống rò rỉ speaker).

---

## 2. Từ điển 29 cột chuẩn (`dataset.csv` & `dataset.jsonl`)

### 2.1. Đường dẫn, định danh & mốc thời gian
| Cột | Kiểu | Đơn vị | Ý nghĩa |
|---|---|---|---|
| `audio_filepath` | string | URI | File chuẩn hóa 16 kHz (`16k.wav` hoặc `ch0_16k.wav` / `ch1_16k.wav`) cho ASR/Diar. |
| `audio_original_filepath` | string | URI | File gốc lossless (`44.1/48 kHz` hoặc FLAC tách từ video) dùng cho TTS. |
| `start` | float | giây | Điểm bắt đầu của đoạn trong file audio thật (`start_ms / 1000`). |
| `end` | float | giây | Điểm kết thúc của đoạn trong file audio thật (`end_ms / 1000`). |
| `audio_id` | string | UUID | ID file gốc (dùng để gom nhóm, ghép đoạn & chia `train/val/test` không rò rỉ). |
| `audio_name` | string | text | Tên file gốc ban đầu. |
| `segment_id` | string | UUID | ID duy nhất của đoạn thoại. |
| `channel` | int | `0`/`1` | Kênh âm thanh. |

### 2.2. Speaker, văn bản & đánh giá ASR
| Cột | Kiểu | Ý nghĩa |
|---|---|---|
| `speaker_id` | string | Mã speaker toàn cục nếu đã nối, ngược lại là `local_label` (`SPK_1`, `Kênh 0`...). |
| `role` | string | Vai trò speaker trong file (`Bác sĩ`, `Bệnh nhân`, `Người nhà`...). |
| `asr_text` | string | Đầu ra gốc bất biến từ model ASR (`Thinklabs STT v1`). |
| `corrected_text` | string | Văn bản đã hiệu đính cuối cùng. **Nếu không chỉnh sửa, hệ thống copy nguyên `asr_text` sang** để pipeline huấn luyện luôn đọc 1 cột duy nhất. |
| `fixed` | `"yes"` / `"no"` | `"yes"` nếu `corrected_text != asr_text`; `"no"` nếu giữ nguyên bản gốc ASR. |
| `verdict` | enum | `correct` / `incorrect` (trống nếu chưa chấm). |
| `error_types` | `;`-str / list | `sai_tu`, `thieu_tu`, `thua_tu`, `sai_dau_thanh`, `sai_phu_am`, `sai_ten_rieng`. |
| `wer_vs_final` | float | WER giữa `asr_text` và `corrected_text` sau chuẩn hóa (`0.0` = khớp). |
| `model_version` | string | Phiên bản model ASR sinh bản gốc. |

### Ví dụ 2 dòng `dataset.jsonl` (`fixed: "no"` vs `fixed: "yes"`)

```json
// Đoạn giữ nguyên (không sửa) -> copy asr_text sang corrected_text, fixed = "no"
{
  "audio_filepath": "local://audio/proj_01/<audio_id>/16k.wav",
  "start": 5.546,
  "end": 7.984,
  "asr_text": "CHÀO BÁC SĨ TÔI TÊN LÀ TRẦN VĂN HÒA",
  "corrected_text": "CHÀO BÁC SĨ TÔI TÊN LÀ TRẦN VĂN HÒA",
  "fixed": "no",
  "verdict": "correct",
  "error_types": [],
  "wer_vs_final": 0.0,
  "snr_db": 26.06
}

// Đoạn đã sửa -> corrected_text khác asr_text, fixed = "yes"
{
  "audio_filepath": "local://audio/proj_01/<audio_id>/16k.wav",
  "start": 33.098,
  "end": 38.864,
  "asr_text": "CƠN ĐAU XUẤT HIỆN NHIỀU KHI NÀO",
  "corrected_text": "CƠN ĐAU XUẤT HIỆN NHIỀU KHI NÀO Ạ",
  "fixed": "yes",
  "verdict": "incorrect",
  "error_types": ["thieu_tu"],
  "wer_vs_final": 0.1429,
  "snr_db": 29.26
}
```

### 2.3. Chất lượng âm thanh & metadata lọc tập train
| Cột | Kiểu | Đơn vị | Ý nghĩa |
|---|---|---|---|
| `sample_rate` | int | Hz | `16000` (cho `audio_filepath`). |
| `language` | string | ISO-639 | Ngôn ngữ (`vi` mặc định). |
| `domain` | string | text | Miền dữ liệu (`general`, `medical`...). |
| `snr_db` | float | dB | Ước lượng SNR khung 20 ms (`p90/p10`, kẹp `[0, 60]`). |
| `rms_dbfs` | float | dBFS | Năng lượng trung bình (RMS). |
| `peak_dbfs` | float | dBFS | Biên độ đỉnh. |
| `clipping_ratio` | float | `0..1` | Tỉ lệ mẫu bão hòa (`\|x\| >= 0.99`). |
| `overlap` | bool | true/false | `true` nếu có nói chồng (nên lọc bỏ khi train TTS). |
| `tags` | `;`-str / list | text | Nhãn đoạn (`nhiễu nền`, `nói chồng`, `không nghe rõ`, `có nhạc`, `không dùng TTS`...). |
| `synthetic` | bool | true/false | `true` nếu là audio tổng hợp. |
| `status` | enum | text | `editing` / `accepted` / `approved`. |
| `content_hash` | string | SHA-256 | Mã băm file gốc chống trùng lặp. |

---

## 3. Quy tắc dữ liệu ASR cho Gipformer / Zipformer / RNN-T

Các mô hình streaming/transducer kiểu **Gipformer, Zipformer, RNN-T** tối ưu khác hẳn với TTS: ưu tiên **tính thực tế của hội thoại** và **chiều dài ổn định** thay vì audio phòng thu sạch 1 speaker.

| Tiêu chí | ASR (`Gipformer / Zipformer / RNN-T`) | TTS (so sánh để tránh nhầm) |
|---|---|---|
| Độ dài mẫu (`end - start`) | **`4 – 15 giây`** (đoạn `< 4s` ghép liên tiếp; tránh `> 15s` để không tốn VRAM lattice RNN-T `(B, T, U, V)` và giữ ổn định attention) | `2 – 12 giây` |
| Nhiễu nền (`noise` / SNR) | **Được phép giữ** (`"nhiễu nền"`, SNR thấp/trung bình) để mô hình bền vững ngoài thực tế | Bắt buộc sạch (`snr_db >= 25`, `clipping_ratio == 0`) |
| Nhiều người nói | **Được phép** (có thể gồm nhiều `speaker_id` luân phiên trong cùng mẫu `4–15s`) | Bắt buộc 1 speaker, không overlap |
| Nói chồng (`overlap`) | **Có thể giữ** nếu nghe rõ và chép đúng lời; chỉ bỏ khi kèm tag `"không nghe rõ"` | Loại bỏ hoàn toàn |
| Loại bỏ bắt buộc | Tag `"không nghe rõ"`, `"thông tin cá nhân"` (PII), hoặc `corrected_text` rỗng | Thêm `"không dùng TTS"`, `"có nhạc"` |
| Nguồn audio & chia tập | `audio_filepath` (WAV 16 kHz mono) + `[start, end]`, đọc `corrected_text`, chia `train/val/test` theo `audio_id` | `audio_original_filepath` lossless |

---

## 4. Công thức Python thực chiến từ `dataset.csv`

### 4.1. Cắt âm thanh on-the-fly theo `[start, end]`

```python
from pathlib import Path
import pandas as pd
import soundfile as sf

STORAGE_ROOT = Path("./data/storage")

def resolve_uri(uri: str) -> Path:
    return STORAGE_ROOT / uri.removeprefix("local://").lstrip("/")

def read_clip(row, use_original: bool = False):
    uri = row["audio_original_filepath"] if use_original else row["audio_filepath"]
    start_s = row["start"]
    end_s = row["end"]
    path = resolve_uri(uri)
    info = sf.info(str(path))
    wav, sr = sf.read(
        str(path),
        start=max(0, int(start_s * info.samplerate)),
        stop=min(info.frames, int(end_s * info.samplerate)),
        dtype="float32",
    )
    return wav, sr
```

### 4.2. Lọc nhanh cho từng tác vụ huấn luyện

```python
df = pd.read_csv("dataset.csv")
dur = df["end"] - df["start"]
tags_str = df["tags"].fillna("")

# 1) Fine-tune ASR (Gipformer / Zipformer / RNN-T): 4-15s, giữ noise & nhiều người nói
asr_df = df[
    dur.between(4.0, 15.0)
    & df["corrected_text"].fillna("").str.strip().ne("")
    & (~tags_str.str.contains("không nghe rõ|thông tin cá nhân", regex=True))
]

# 2) Fine-tune TTS sạch (dùng audio_original_filepath + start..end)
tts_df = df[
    (~df["overlap"])
    & (~tags_str.str.contains("không dùng TTS|có nhạc|thông tin cá nhân", regex=True))
    & (df["snr_db"] >= 25.0)
    & (df["clipping_ratio"] == 0.0)
    & dur.between(2.0, 12.0)
]

# 3) Hard-Example Mining & sửa lỗi LLM / ITN (chỉ lấy câu có chỉnh sửa fixed == "yes")
hard_asr = df[df["fixed"] == "yes"]
llm_pairs = hard_asr[["asr_text", "corrected_text", "error_types", "wer_vs_final"]]
```

### 4.3. Ghép đoạn liên tiếp (Utterance Stitching) cho Gipformer / Zipformer / RNN-T (`4 – 15s`)

Cho phép ghép **nhiều người nói** và đoạn **có nhiễu nền** cùng `audio_id` theo đúng thứ tự thời gian; bỏ qua đoạn `"không nghe rõ"` / PII trước khi ghép để không làm bẩn nhãn.

```python
def stitch_asr_segments(
    df: pd.DataFrame,
    min_duration_s: float = 4.0,
    max_duration_s: float = 15.0,
    max_gap_s: float = 1.5,
) -> pd.DataFrame:
    tags_str = df["tags"].fillna("")
    clean = df[
        df["corrected_text"].fillna("").str.strip().ne("")
        & (~tags_str.str.contains("không nghe rõ|thông tin cá nhân", regex=True))
    ]
    rows = []
    for _, grp in clean.sort_values(["audio_id", "start"]).groupby("audio_id"):
        cur = None
        for r in grp.to_dict("records"):
            can_merge = (
                cur is not None
                and (r["end"] - cur["start"]) <= max_duration_s
                and (r["start"] - cur["end"]) <= max_gap_s
            )
            if can_merge:
                cur["end"] = r["end"]
                cur["corrected_text"] = f"{cur['corrected_text']} {r['corrected_text']}".strip()
                cur["asr_text"] = f"{cur['asr_text']} {r['asr_text']}".strip()
                cur["fixed"] = "yes" if cur["corrected_text"] != cur["asr_text"] else "no"
                merged_tags = {
                    t.strip()
                    for t in f"{cur.get('tags') or ''};{r.get('tags') or ''}".split(";")
                    if t.strip()
                }
                cur["tags"] = ";".join(sorted(merged_tags))
            else:
                if cur and (cur["end"] - cur["start"]) >= min_duration_s:
                    rows.append(cur)
                cur = dict(r)
        if cur and (cur["end"] - cur["start"]) >= min_duration_s:
            rows.append(cur)
    return pd.DataFrame(rows)
```

### 4.4. Tự chia `train/val/test` theo `audio_id` (tránh rò rỉ speaker)

```python
import hashlib

def assign_split(audio_id: str, seed: int = 42) -> str:
    b = int.from_bytes(hashlib.sha256(f"{seed}:{audio_id}".encode()).digest()[:4], "big") % 100
    return "train" if b < 80 else ("val" if b < 90 else "test")

df["split"] = df["audio_id"].map(assign_split)
```

Với **Diarization**, chấm DER trực tiếp bằng `pyannote.metrics` trên `diarization.rttm` + `evaluation.uem`.
