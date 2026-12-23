# Tổng quan kiến trúc hệ thống (v3)

## 1. Kiến trúc 3 tầng + Pipeline AI cục bộ

```text
[Trình duyệt: React + TS + AntD + wavesurfer.js v7]
          │  REST/JSON + JWT (access 30p + refresh)
          ▼
[API Server: FastAPI + SQLAlchemy 2 + Alembic]
   ├── PostgreSQL 16 (metadata, JSONB, immutable transcripts, audit_log)
   ├── MinIO / S3 (audio gốc, WAV 16kHz, peaks, export; presigned URL 15p)
   └── Redis + Celery
          ├── Queue `cpu` (worker-cpu): normalize, vad, asr (int8), classify
          └── Queue `gpu` (worker-gpu): diarization (pyannote), llm
```

Toàn bộ chạy **100% on-premise**: không gọi API ngoài, trọng số model tải sẵn cục bộ. Người dùng chỉ nhìn thấy các đoạn thoại khi cả 6 bước pipeline hoàn tất (`todo`), đảm bảo tốc độ giao diện độc lập với tốc độ xử lý của ASR/LLM.

## 2. Phân quyền RBAC (4 vai trò, kiểm tra ở tầng API → HTTP 403)

- `is_super_admin` là cờ toàn hệ thống trên bảng `users`.
- `admin`, `reviewer`, `annotator` gắn theo từng project qua `user_project_roles` (một người có thể là Reviewer ở project A và Annotator ở project B).
- **Ba quy tắc cứng**:
  1. Không ai được duyệt đoạn do chính mình sửa (`reviewer_id != last_editor_id`).
  2. Annotator và Reviewer chỉ nghe/tải audio của file hoặc đoạn được giao (presigned URL hết hạn sau 15 phút).
  3. Mọi thao tác sửa, duyệt, mở khóa và export đều ghi vào `audit_log`.

| Chức năng | Super admin | Admin | Reviewer | Annotator |
|---|:-:|:-:|:-:|:-:|
| Tạo/khóa tài khoản, bật/tắt model, ngưỡng mặc định | Có | — | — | — |
| Thêm thành viên, gán vai trò project | Có | Project của mình | — | — |
| Tạo project, label schema, guideline, ngưỡng cắt, tỉ lệ lấy mẫu | Có | Có | — | — |
| Upload audio, import transcript cũ, xem/chạy lại pipeline | Có | Có | — | — |
| Giao file cho Annotator | Có | Có | — | — |
| Nghe audio | Có | Cả project | File/đoạn được giao | File được giao |
| Sửa transcript, Đúng/Sai, tách/ghép, role/tag, nộp file | Có | Có | File được giao | File được giao |
| Duyệt (Approve/Reject) | Có | Có | Đoạn được giao (trừ đoạn mình sửa) | — |
| Mở khóa đoạn `approved` / `accepted` | Có | Có | — | — |
| Export dataset | Có | Project của mình | — | — |
| Dashboard | Toàn hệ thống | Project của mình | Việc của mình | Việc của mình |
| Audit log / lịch sử thao tác | Toàn hệ thống | Project của mình | Của mình | Của mình |

## 3. Pipeline bán tự động 6 bước

1. **Chuẩn hóa**: `ffmpeg` → nhận audio (`.wav`, `.mp3`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`, `.wma`, `.amr`, `.aiff`) và **video extract-only** (`.mp4`, `.mov`, `.mkv`, `.webm`, `.avi`, `.m4v`, `.ts`, `.3gp` — tách audio bằng `ffmpeg -vn`, giữ audio gốc lossless cho TTS v1.1, không copy video nặng sang bucket `audio`). Xuất WAV 16 kHz mono 16-bit (stereo tách riêng từng kênh), đo WADA-SNR, độ dài, âm lượng, số kênh, tạo peaks cho waveform.
   - **Đường vào dữ liệu (Ingest)**: (1) Thư mục Drop-zone trên server (`/srv/voicelabel/incoming/<project_id>/`) + Sync API/CLI; (2) Bucket MinIO `incoming/<project_id>/` (`mc mirror`) + Webhook/Sync API; (3) Upload lẻ trên web.
   - **Dual-endpoint MinIO**: tách `MINIO_INTERNAL_ENDPOINT` (API/Worker nội bộ) và `MINIO_PUBLIC_ENDPOINT` (ký Presigned URL SigV4 cho trình duyệt, TTL 15 phút, bật CORS + `HEAD` + `HTTP 206 Range`).
2. **Cắt đoạn (VAD)**: Silero VAD cắt tại khoảng lặng ≥ 300 ms; độ dài mục tiêu 3–15 s, tối đa 20 s, đệm 150 ms hai đầu. Lưu cả biên VAD gốc (cho RTTM) và biên đã đệm (cho STT/TTS). Đoạn < 1 s gộp vào đoạn kề cùng speaker nếu cách < 300 ms.
3. **Diarization (tùy chọn)**: `pyannote community-1` (trọng số tải sẵn) gán `SPK_1`, `SPK_2…`, đánh dấu `overlap_regions`, tách đoạn tại điểm đổi speaker. File stereo bỏ qua bước này, dùng kênh làm speaker.
4. **ASR trên CPU**: Model STT int8 (faster-whisper hoặc sherpa-onnx, chốt sau benchmark task B5), trả word timestamps + xác suất từng từ (thiếu thì forced alignment). Đây là bản được chấm Đúng/Sai.
5. **LLM hậu xử lý**: Thêm dấu câu, viết hoa, sửa chính tả, chuẩn hóa số/ngày và sinh `text_spoken`. Cấm thêm, bớt hoặc diễn đạt lại. Nếu `WER(ASR, LLM)` trên dạng đọc > 15% thì loại bản LLM, giữ bản ASR.
6. **Phân loại ưu tiên**:
   - **Xanh (`green`)**: confidence trung bình ≥ 0,8, mọi từ ≥ 0,5, LLM chỉ đổi dấu câu/chữ hoa.
   - **Đỏ (`red`)**: confidence trung bình < 0,6, bản LLM bị loại, có nói chồng (`overlap`), hoặc SNR < 10 dB.
   - **Vàng (`yellow`)**: các trường hợp còn lại.

> **Ràng buộc an toàn**: Không cho phép chạy lại bước cắt đoạn (`step=vad`) trên file audio đã có người sửa.

## 4. State Machine của đoạn (7 trạng thái)

```text
pending (pipeline đang chạy)
   └─▶ todo (pipeline xong)
         ├─▶ discarded (không phải tiếng nói; RTTM coi là vùng im lặng)
         └─▶ editing (mở sửa / bị Reject / mới tách-ghép-tạo / admin reopen)
               ├─▶ discarded
               └─▶ [Nộp file → lấy mẫu Đỏ 100%, Vàng 30%, Xanh 10%]
                     ├─▶ accepted (không bị lấy mẫu → được export)
                     └─▶ in_review (giao Reviewer khác người sửa)
                           ├─▶ approved (Approve → được export)
                           └─▶ editing (Reject + lý do bắt buộc)
```

- **Tỉ lệ Reject > 20%** trong mẫu của một file → cả file chuyển sang duyệt **100%**.
- **Tách / Ghép / Tạo**: tạo segment mới ở trạng thái `editing`, đánh dấu segment cũ `superseded = true`, ghi `segment_lineage`, hủy verdict/review cũ. Chặn ghép 2 đoạn khác speaker; cảnh báo nếu đoạn ghép dài > 20 s.
- **Mở khóa (`reopen`)**: chỉ Admin/Super admin thực hiện trên đoạn `approved` hoặc `accepted`.
- **Chống ghi đè**: mỗi đoạn có `version`; gửi cập nhật với `version` cũ trả về HTTP `409`.

## 5. Quy tắc nút "Đúng" (theo v3)

- Người gán nhãn bấm **Đúng** khi bản ASR không sai từ nào (bỏ qua dấu câu và chữ hoa).
- Văn bản bản cuối lưu vào `transcripts` (`source = human`):
  - Nếu bản LLM **chỉ đổi dấu câu / chữ hoa** (chuẩn hóa văn bản đọc `normalize(asr) == normalize(llm)`) → lấy **bản LLM** (có dấu câu chuẩn).
  - Ngược lại (LLM có thay đổi từ/số/nội dung) → lấy **nguyên bản ASR**.
- Cài đặt tham chiếu nằm tại `shared/src/vn_voice_shared/text_norm/normalizer.py:resolve_correct_verdict_text`.
