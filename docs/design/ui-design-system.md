# Hệ thống Thiết kế UI — VoiceLabel Studio

Tài liệu này kết hợp kết quả từ `ui-ux-pro-max` ([MASTER.md](../../design-system/voicelabel-studio/MASTER.md)), các mockup trong `v3.docx` (trang 7, 8, 10, 11, 12, 13) và chuẩn truy cập **Modern Web Guidance (WCAG 2.2 AA)**.

## 1. Hướng thẩm mỹ & Design Tokens
- **Phong cách**: Minimalism & Swiss Style, mật độ cao (`density: 8/10`), ít biến thiên (`variance: 3/10`), chuyển động tinh tế (`motion: 2/10`) — tối ưu cho người gán nhãn làm việc liên tục nhiều giờ với dữ liệu y tế.
- **Bảng màu** (khai báo tại `frontend/src/styles/tokens.css`, đồng bộ Ant Design v5 `ConfigProvider`):
  - Primary (Medical Teal): `#0891B2` · Hover: `#0E7490` · Tint: `#ECFEFF`
  - Surface / Background: `#F4F8FA` · Card: `#FFFFFF` · Border: `#DDE6EC`
  - Foreground Text: `#0F172A` · Muted Text: `#475569` (độ tương phản ≥ 4.5:1)
  - Priority: Đỏ `#DC2626` (`#FEE2E2`), Vàng `#D97706` (`#FEF3C7`), Xanh `#16A34A` (`#DCFCE7`)
  - Diff màn Duyệt: Xóa `#991B1B` trên nền `#FEE2E2` (gạch ngang) · Thêm `#166534` trên nền `#DCFCE7`
  - Waveform Speakers: `SPK_1` `#0891B2`, `SPK_2` `#D97706`, `SPK_3` `#16A34A`, `SPK_4` `#6366F1`
- **Typography (100% offline-safe)**:
  - Heading: `'Figtree', 'Segoe UI', system-ui, sans-serif`
  - Body: `'Noto Sans', 'Segoe UI', system-ui, sans-serif` (hiển thị dấu thanh tiếng Việt rõ nét)
  - Timestamp / Waveform / JSON: `'JetBrains Mono', ui-monospace, 'Cascadia Mono', monospace`
- **Icon**: Chỉ dùng SVG (`@ant-design/icons`), **không dùng emoji làm icon UI**.

## 2. Bản đồ 15 màn hình (bám `v3.docx` trang 5–6)

| # | Màn hình | Route | Vai trò | Ghi chú triển khai Sprint 0 |
|---|---|---|---|---|
| 1 | Đăng nhập | `/login` | Tất cả | Form có `<label for>`, `autocomplete`, đổi mật khẩu lần đầu |
| 2+9 | Dashboard & Pipeline | `/` | Theo vai trò | Bám mockup v3 trang 7 (4 KPI + thanh 6 bước + tốc độ reviewer + lỗi ASR) |
| 3 | Người dùng | `/admin?tab=users` | Super admin, Admin | Tạo/khóa tài khoản, gán vai trò theo project |
| 4 | Cấu hình model | `/admin?tab=models` | Super admin | Bật/tắt model cục bộ, số luồng CPU, license |
| 5 | Audit log | `/admin?tab=audit` | Super admin, Admin | Ai sửa gì, trước/sau, lọc theo user/project |
| 6+7 | Project & Cài đặt | `/projects` | Super admin, Admin | Bám mockup v3 trang 11 (`cut_params`, `label_schema`, model, diarization) |
| 8+9+10 | Upload, Pipeline & Phân công | `/files` | Admin | Bám mockup v3 trang 12 (upload dropzone, trạng thái 6 bước, chia đều tải) |
| 11 | Hàng đợi của tôi | `/queue` | Annotator, Reviewer | File/đoạn được giao + tab Lịch sử |
| 12 | **Editor** | `/editor/:audioId` | Annotator, Reviewer, Admin | Bám mockup v3 trang 8 (4 vùng + `wavesurfer.js` v7 + phím tắt) |
| 13 | **Duyệt** | `/review` | Reviewer, Admin | Bám mockup v3 trang 10 (diff theo dạng đọc, Approve `A` / Reject `R`) |
| 14 | QA & Export | `/exports` | Admin | Chọn STT (JSONL), RTTM+UEM, ASR Eval CSV & xem manifest |
| 15 | TTS (v1.1 preview) | `/tts` | Admin, Reviewer | Bám mockup v3 trang 13 (Tuyển chọn + Đánh giá MOS/A-B) |
| 16 | **Hướng dẫn sử dụng** | `/guide` | Tất cả | Quy trình theo vai trò, hướng dẫn từng màn, quy tắc Đỏ/Vàng/Xanh & nút Đúng, bảng phím tắt lọc được, FAQ (`<details>`) |
| — | Trợ giúp nhanh theo ngữ cảnh | Drawer `?` / `Shift+?` | Tất cả | Mở nhanh bước thao tác, phím tắt và cảnh báo của màn hình đang xem |

> **Điều hướng đã tối ưu:** Sidebar chia 4 nhóm rõ ràng (*Làm việc hằng ngày*, *Quản lý dữ liệu*, *Hệ thống*, *Hỗ trợ*) tự động ẩn/hiện theo vai trò; mọi thao tác chính đều có toast phản hồi + `aria-live="polite"`.

## 3. Phím tắt Editor mặc định & lưu ý Unikey/EVKey

| Phím | Thao tác |
|---|---|
| `Ctrl+Space` | Phát / dừng đoạn hiện tại |
| `Ctrl+Enter` | Lưu, đánh dấu **Sai – đã sửa**, sang đoạn kế |
| `Ctrl+Shift+Enter` | Đánh dấu **Đúng**, sang đoạn kế |
| `Ctrl+K` / `Ctrl+M` | Tách đoạn / Ghép với đoạn kế cùng speaker |
| `Ctrl+Alt+N` | Tạo đoạn mới từ vùng chọn *(mặc định an toàn thay cho `Ctrl+Shift+N` bị trình duyệt chiếm)* |
| `Ctrl+Delete` | Đánh dấu "không phải tiếng nói" (Loại bỏ) |
| `Alt+1…9` | Gán role thứ 1…9 cho speaker của đoạn |
| `Ctrl+[` / `Ctrl+]` | Lùi / tiến 1 giây |
| `Ctrl+↑` / `Ctrl+↓` | Tăng / giảm tốc độ phát (0,5×–2×) |
| `A` / `R` | Màn Duyệt: Approve / Reject |

## 4. Yêu cầu Accessibility (WCAG 2.2 AA — Modern Web Guidance)
- **Landmarks**: `<header>`, `<nav aria-label="Điều hướng chính">`, `<main id="main-content" tabindex="-1">`, `<a class="skip-link" href="#main-content">`.
- **Toolbar**: Thanh điều khiển waveform/editor dùng `role="toolbar"` với `aria-label` rõ ràng và điều hướng bằng mũi tên.
- **Native controls**: Chip lỗi ASR và tag đoạn dùng `<button type="button" aria-pressed="true|false">` (không dùng `<div>` click).
- **Focus & Motion**: `:focus-visible` ring 2px màu `#0891B2` + `outline-offset: 2px`; tôn trọng `@media (prefers-reduced-motion: reduce)`.
- **Live region**: Một `<div role="status" aria-live="polite" class="visually-hidden">` tập trung để thông báo lưu nháp/Approve/Reject.
- **Màu sắc không phải tín hiệu duy nhất**: Chấm màu Đỏ/Vàng/Xanh luôn đi kèm nhãn text hoặc trạng thái.
