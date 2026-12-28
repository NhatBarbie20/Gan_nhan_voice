# Hệ thống Thiết kế UI — ThinkLabel Studio

Tài liệu này kết hợp kết quả từ `ui-ux-pro-max` ([MASTER.md](../../design-system/voicelabel-studio/MASTER.md)), các mockup trong `v3.docx` (trang 7, 8, 10, 11, 12, 13) và chuẩn truy cập **Modern Web Guidance (WCAG 2.2 AA)**.

## 1. Quy tắc làm Frontend (Ngắn gọn)
- **Thương hiệu & Màu:** Logo mark tách nền [thinklabel-logo-mark.png](../../frontend/public/thinklabel-logo-mark.png) (màu gốc `#273869`) + tên **ThinkLabel Studio**. Dùng **1 accent** `#0891B2`, nền `#F4F8FA`, chữ `#0F172A`/`#475569` (tương phản ≥ 4.5:1). **Cấm** `#000000`, gradient tím/neon AI và emoji làm icon UI (chỉ dùng SVG `@ant-design/icons`).
- **Tỉ lệ 3 bậc & Số liệu:** `controlHeight` thống nhất `26px` (compact) / `32px` (mặc định) / `36–38px` (nổi bật), nút phẳng không shadow. Mọi số đếm, dải đoạn (`#1–#16`), số thứ tự gốc (`seg_index`), thời lượng và ngày giờ dùng class `.mono` (`tabular-nums`). Chip/Tag 1 dòng `nowrap`, dài thì cắt gọn kèm `Tooltip`.
- **Dữ liệu thật & Ngữ nghĩa theo đoạn:** Không dùng số liệu giả/mockup; bước chưa tích hợp ghi rõ `Chưa bật` / `Not ready`. Mọi màn phân công, hàng đợi và Editor đều thao tác/hiển thị theo **đoạn cắt (`seg_index` gốc của toàn file)**, tránh nhãn "cả file" / "giao file".
- **Màu Annotator xác định:** Dùng `getAnnotatorColor(userId)` (`frontend/src/utils/annotatorColors.ts`) đồng bộ giữa chip, thanh phân bổ đoạn và bảng đoạn cắt; luôn kèm tên + số đoạn/dải đoạn.
- **Múi giờ & API:** Mọi log/ngày giờ hiển thị theo **GMT+7 (`Asia/Ho_Chi_Minh`)** qua `frontend/src/utils/datetime.ts`. Khi đổi API, cập nhật `docs/contracts/openapi.yaml` → chạy `npm run gen:api` trước khi code UI. RBAC bắt buộc thực thi ở tầng Backend.
- **Accessibility & Phím tắt:** Label rõ trên mọi input, `aria-hidden="true"` cho icon trang trí, `aria-label` cho nút chỉ có icon, `<button aria-pressed>` cho chip, `:focus-visible` rõ nét, tôn trọng `prefers-reduced-motion`, `preventDefault()` cho phím tắt Windows/Unikey (`Ctrl+Alt+N`).
- **Nghiệm thu bắt buộc:** Chạy `npm run typecheck && npm run build` sau lần sửa cuối trước khi báo xong.

## 2. Hướng thẩm mỹ & Design Tokens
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

## 3. Bản đồ màn hình (bám `v3.docx` & bản triển khai hiện tại)

| # | Màn hình | Route | Vai trò | Ghi chú triển khai |
|---|---|---|---|---|
| 1 | Đăng nhập | `/login` | Tất cả | Logo ThinkLabel Studio, `<label>` + `autocomplete`, không ép đổi mật khẩu lần đầu |
| 2 | Dashboard & Pipeline | `/` | Theo vai trò | 4 KPI số liệu thật + 6 bước pipeline + thống kê lỗi ASR |
| 3 | **Tài khoản & Phân quyền** | `/accounts` | Super admin, Admin project | Trang toàn cục (ẩn bộ chọn project): tạo user kèm gán đa project, Drawer phân nhiều project với vai trò riêng |
| 4 | Hệ thống & Audit | `/admin` | Super admin, Admin | 2 tab: Cấu hình model runtime & Audit log (`GMT+7`), có nút sang `/accounts` |
| 5 | Cài đặt Project | `/projects` | Super admin, Admin | `cut_params`, `label_schema`, lấy mẫu duyệt & thành viên project (hiển thị đoạn còn / tổng) |
| 6 | **Dữ liệu & Phân đoạn** | `/files` | Super admin, Admin | Nhập dữ liệu thu gọn + 2 chế độ: *Theo File & Phân bổ đoạn* (thanh màu + mở rộng chọn đoạn) & *Danh sách đoạn (Segment Pool)* |
| 7 | Các đoạn được giao | `/queue` | Tất cả | Dải đoạn (`#1–#16 · 16/32đ`), hạn & lịch sử (`GMT+7`) |
| 8 | **Editor** | `/editor/:audioId` | Tất cả | Luôn giữ số thứ tự gốc (`seg_index` của toàn file), live word diff & phím tắt |
| 9 | Duyệt chéo | `/review` | Reviewer, Admin | Diff dạng đọc, Approve `A` / Reject `R` |
| 10 | QA & Export | `/exports` | Admin | Xuất 1 gói ZIP `master` (`29` cột CSV/JSONL + RTTM/UEM + manifest, `GMT+7`) |
| 11 | TTS (v1.1 preview) | `/tts` | Admin, Reviewer | Thẻ lộ trình trung thực (không số liệu giả) |
| 12 | Hướng dẫn sử dụng | `/guide` | Tất cả | Quy trình theo vai trò, quy tắc Đỏ/Vàng/Xanh & nút Đúng, bảng phím tắt, FAQ |
| — | Trợ giúp nhanh theo ngữ cảnh | Drawer `?` / `Shift+?` | Tất cả | Mở nhanh bước thao tác, phím tắt và cảnh báo của màn hình đang xem |

> **Điều hướng:** Sidebar chia 3 nhóm (*Làm việc hằng ngày*, *Quản lý dữ liệu*, *Hệ thống*) tự động ẩn/hiện theo vai trò; Header hiện vai trò cạnh tên project để dễ nhận biết quyền khi làm việc đa project.

## 4. Phím tắt Editor mặc định & lưu ý Unikey/EVKey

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

## 5. Yêu cầu Accessibility (WCAG 2.2 AA — Modern Web Guidance)
- **Landmarks**: `<header>`, `<nav aria-label="Điều hướng chính">`, `<main id="main-content" tabindex="-1">`, `<a class="skip-link" href="#main-content">`.
- **Toolbar**: Thanh điều khiển waveform/editor dùng `role="toolbar"` với `aria-label` rõ ràng và điều hướng bằng mũi tên.
- **Native controls**: Chip lỗi ASR và tag đoạn dùng `<button type="button" aria-pressed="true|false">` (không dùng `<div>` click).
- **Focus & Motion**: `:focus-visible` ring 2px màu `#0891B2` + `outline-offset: 2px`; tôn trọng `@media (prefers-reduced-motion: reduce)`.
- **Live region**: Một `<div role="status" aria-live="polite" class="visually-hidden">` tập trung để thông báo lưu nháp/Approve/Reject.
- **Màu sắc không phải tín hiệu duy nhất**: Chấm màu Đỏ/Vàng/Xanh luôn đi kèm nhãn text hoặc trạng thái.
