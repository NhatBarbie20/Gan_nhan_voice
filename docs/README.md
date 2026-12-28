# Tài liệu kỹ thuật — ThinkLabel Studio

Thư mục `docs/` lưu thiết kế và đặc tả theo cách **incremental** (tăng dần theo từng increment/sprint). Tài liệu gốc nằm tại root:
- `Kiến_trúc_hệ_thống_gán_nhãn_dữ_liệu_giọng_nói_STT_v3.docx` (**nguồn chân lý ưu tiên cao nhất**)
- `v1.0_spec_plan.md` (kế hoạch nhân sự, timeline, chi tiết vận hành)

## Chỉ mục tài liệu

| Tài liệu | Nội dung | Trạng thái |
|---|---|---|
| [increments/roadmap.md](increments/roadmap.md) | Lộ trình chia nhỏ chức năng `Inc-0` → `Inc-5` (v1.0 → v1.1 TTS → v1.2 Voice-to-Form) | Sprint 0 |
| [architecture/system-overview.md](architecture/system-overview.md) | Kiến trúc 3 tầng, RBAC 4 vai trò, pipeline 6 bước, state machine 7 trạng thái, quy tắc nút Đúng | Sprint 0 |
| [contracts/database-schema.md](contracts/database-schema.md) | Schema PostgreSQL 16 (20 bảng bám v3: v1.0 + v1.1 TTS) | Sprint 0 |
| [contracts/openapi.yaml](contracts/openapi.yaml) | Hợp đồng REST API OpenAPI 3.1 (dùng chung cho Backend & Frontend codegen) | Sprint 0 |
| [contracts/adapter-contract.md](contracts/adapter-contract.md) | Hợp đồng adapter pipeline 6 bước & luật chuẩn hóa văn bản tiếng Việt | Sprint 0 |
| [contracts/sample-pipeline-output.json](contracts/sample-pipeline-output.json) | JSON mẫu (`aud_0042.wav`) để Người A & C tích hợp song song | Sprint 0 |
| [design/ui-design-system.md](design/ui-design-system.md) | Quy tắc làm Frontend ngắn gọn, design tokens, logo ThinkLabel Studio, bản đồ màn hình mới (`/accounts`, `/files`, `/editor`), WCAG 2.2 AA & phím tắt | Đã cập nhật |
| [data/export-schema-and-training-guide.md](data/export-schema-and-training-guide.md) | Từ điển 29 cột CSV/JSONL `master`, quy tắc ASR **Gipformer/Zipformer/RNN-T (`4–15s`, giữ noise & nhiều speaker)** & công thức Python cắt/ghép | Đã cập nhật |
| [infra/docker-compose-plan.md](infra/docker-compose-plan.md) | Kế hoạch triển khai Docker Compose theo từng giai đoạn (chưa tạo file compose) | Sprint 0 |

## Quy tắc giải quyết xung đột (`v3 > v1.0`)

Khi `v3.docx` và `v1.0_spec_plan.md` có điểm khác nhau, **ưu tiên `v3.docx`** và giữ lại các chi tiết vận hành không xung đột từ `v1.0`:

| Hạng mục | Quyết định đã chốt | Nguồn |
|---|---|---|
| Lưu nháp transcript | Bảng `transcript_drafts` + `PUT /segments/{id}/draft` (kết hợp cache tạm localStorage nếu mất mạng) | v3 |
| Giao việc & hàng đợi | Bảng `tasks` (`annotate`/`review`, `segment_ids`, `due_at`, `state`) + `GET /tasks/me`, `POST /tasks` | v3 |
| Tên bảng đánh giá ASR | `asr_judgements` (bổ sung `user_id`, `created_at` không xung đột) | v3 + v1.0 |
| Cài đặt project | 4 cột JSONB tách biệt: `label_schema`, `cut_params`, `review_sampling`, `model_config` | v3 |
| Speaker toàn cục & TTS | Tạo sẵn bảng `speakers`, `tts_eval_sets`, `tts_ratings` và cột nullable `file_speakers.speaker_id` | v3 |
| Audio stereo | `audio_files.uri_16k` lưu JSONB array (mono = 1 phần tử, stereo = 2 kênh) | v3 + v1.0 |
| Quy tắc nút **Đúng** | ASR không sai từ nào (bỏ dấu câu/chữ hoa); lấy dòng LLM nếu LLM chỉ đổi dấu câu/chữ hoa, ngược lại lấy dòng ASR | v3 |
| Bổ sung vận hành | Giữ `segments.last_editor_id`, `segments.work_ms`, `audit_log.project_id`, `exports.manifest` | v1.0 + v3 |
| Phím tắt Tạo đoạn | Mặc định `Ctrl+Alt+N` (tránh Chrome/Edge chiếm `Ctrl+Shift+N`), cho phép tùy chỉnh cá nhân | v1.0 + v3 |

## Nguyên tắc viết tài liệu incremental
1. Mỗi PR/increment thêm chức năng mới cập nhật **đúng mục bị ảnh hưởng** trong `docs/` (không viết lặp sang file mới tràn lan).
2. Mọi thay đổi schema DB hoặc endpoint API phải cập nhật `contracts/database-schema.md` / `contracts/openapi.yaml` trước, rồi mới sinh lại `frontend/src/api/schema.d.ts` và migration Alembic.
