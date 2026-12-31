import type { AppRole } from "../context/RolePreviewContext";

export interface RoleWorkflow {
  role: AppRole;
  title: string;
  tagline: string;
  startRoute: string;
  startLabel: string;
  steps: { title: string; description: string }[];
}

export interface ScreenGuide {
  id: string;
  route: string;
  title: string;
  summary: string;
  roles: AppRole[];
  guideHash: string;
  steps: string[];
  tips: string[];
  shortcuts?: { keys: string; action: string }[];
  warning?: string;
}

export interface ShortcutItem {
  keys: string;
  action: string;
  group: "Editor — Chấm & Sửa" | "Editor — Phát & Cắt ghép" | "Duyệt chéo" | "Toàn hệ thống";
  note?: string;
}

export interface PriorityRule {
  key: "red" | "yellow" | "green";
  label: string;
  dotClass: string;
  bg: string;
  border: string;
  criteria: string;
  action: string;
}

export interface FaqItem {
  question: string;
  answer: string;
  tag: string;
}

export const ROLE_WORKFLOWS: RoleWorkflow[] = [
  {
    role: "annotator",
    title: "Annotator (Người gán nhãn)",
    tagline: "Nghe audio, sửa transcript máy sinh, chấm Đúng/Sai cho ASR và nộp file.",
    startRoute: "/queue",
    startLabel: "Mở Việc của tôi",
    steps: [
      { title: "Nhận file được giao", description: "Vào Các đoạn được giao, chọn file có nhiều đoạn Đỏ hoặc sắp tới hạn." },
      { title: "Gán role cho speaker", description: "Nghe 1 đoạn đầu và gán role (Bác sĩ/Bệnh nhân/Người nhà) bằng Alt+1..3 — áp dụng cho cả file." },
      { title: "Xử lý từng đoạn", description: "Ưu tiên lọc Chỉ Đỏ. Sửa trực tiếp ở ô Bản cuối, chọn Đúng (Ctrl+Shift+Enter) hoặc Sai – đã sửa (Ctrl+Enter)." },
      { title: "Cắt / Ghép / Loại đoạn", description: "Nếu máy cắt sai biên thì kéo hoặc dùng Tách (Ctrl+K), Ghép (Ctrl+M), Tạo (Ctrl+Alt+N), Loại (Ctrl+Del)." },
      { title: "Nộp file", description: "Khi mọi đoạn đều đã có verdict hoặc Loại bỏ, bấm Nộp file để hệ thống lấy mẫu gửi duyệt chéo." },
    ],
  },
  {
    role: "reviewer",
    title: "Reviewer (Người duyệt chéo)",
    tagline: "Kiểm tra diff các đoạn được lấy mẫu (không bao giờ duyệt đoạn chính mình sửa).",
    startRoute: "/review",
    startLabel: "Mở Duyệt nhãn",
    steps: [
      { title: "Xem hàng đợi duyệt", description: "Vào Duyệt chéo hoặc Các đoạn được giao để xem các đoạn được hệ thống giao." },
      { title: "So sánh diff theo dạng đọc", description: "Đọc phần tô đỏ gạch ngang (bị xóa) và xanh lá (được thêm). Có thể chuyển qua so với bản LLM." },
      { title: "Approve hoặc Reject", description: "Nhấn A để Approve. Nếu sai, nhập lý do cụ thể rồi nhấn R để trả về cho Annotator sửa lại." },
      { title: "Theo dõi ngưỡng Reject", description: "Nếu tỉ lệ Reject trong mẫu của một file vượt 20%, cả file sẽ tự động chuyển sang duyệt 100%." },
    ],
  },
  {
    role: "admin",
    title: "Admin (Quản lý dữ liệu project)",
    tagline: "Cài đặt ngưỡng cắt đoạn, upload audio, giao việc, xử lý lỗi pipeline và export dataset.",
    startRoute: "/",
    startLabel: "Mở Dashboard điều phối",
    steps: [
      { title: "Cài đặt project", description: "Thiết lập mục đích dữ liệu, danh sách role/tag, ngưỡng cắt VAD và tỉ lệ lấy mẫu Đỏ/Vàng/Xanh." },
      { title: "Upload & theo dõi pipeline", description: "Đưa file WAV/MP3/M4A lên ở màn File & Phân công; chạy lại bước lỗi (trừ bước cắt đoạn nếu đã có người sửa)." },
      { title: "Giao việc theo file", description: "Chọn file chưa giao (ưu tiên nhiều đoạn Đỏ) và chia đều theo giờ audio cho Annotator." },
      { title: "Kiểm tra QA & Export", description: "Khi các đoạn đã approved/accepted, xuất STT (JSONL chia theo file), RTTM+UEM hoặc CSV đánh giá ASR." },
    ],
  },
  {
    role: "super_admin",
    title: "Super admin (Quản trị hệ thống)",
    tagline: "Quản lý tài khoản toàn hệ thống, bật/tắt model cục bộ và giám sát audit log.",
    startRoute: "/admin",
    startLabel: "Mở quản trị hệ thống",
    steps: [
      { title: "Tạo & khóa tài khoản", description: "Cấp tài khoản nội bộ, gán cờ Super admin hoặc Admin theo từng project." },
      { title: "Bật/tắt model cục bộ", description: "Kiểm soát license, phiên bản và số luồng CPU của các model VAD, Diarization, ASR, LLM." },
      { title: "Rà soát Audit log", description: "Theo dõi lịch sử sửa, duyệt, mở khóa và export trên toàn hệ thống." },
    ],
  },
];

export const SCREEN_GUIDES: ScreenGuide[] = [
  {
    id: "dashboard",
    route: "/",
    title: "Dashboard & Pipeline",
    summary: "Nơi theo dõi tiến độ tổng quan, phát hiện bước pipeline bị kẹt và xem loại lỗi ASR phổ biến.",
    roles: ["super_admin", "admin", "reviewer", "annotator"],
    guideHash: "screens",
    steps: [
      "Xem thanh Bắt đầu nhanh ngay dưới tiêu đề để vào thẳng công việc chính theo vai trò.",
      "Quan sát 6 ô Pipeline: ô viền đỏ cho biết bước đang có lỗi — bấm trực tiếp vào ô đó để sang màn xử lý.",
      "Dùng bảng Tốc độ Reviewer và biểu đồ Loại lỗi ASR để ưu tiên hỗ trợ người mới hoặc cải tiến model.",
    ],
    tips: [
      "Chỉ số 'Công gán / 1 giờ audio' mục tiêu pilot là dưới 3,0 giờ.",
      "Bản Sprint 0 hiển thị số liệu minh họa; số liệu thật sẽ kết nối API ở Sprint 1–4.",
    ],
  },
  {
    id: "queue",
    route: "/queue",
    title: "Việc của tôi",
    summary: "Danh sách file cần gán nhãn, đoạn cần duyệt chéo và tab Lịch sử thao tác cá nhân.",
    roles: ["reviewer", "annotator", "admin"],
    guideHash: "screens",
    steps: [
      "Ưu tiên file có hạn hoàn thành gần nhất hoặc số lượng đoạn Đỏ cao.",
      "Bấm 'Tiếp tục gán' để mở Editor hoặc 'Bắt đầu duyệt' để mở Duyệt chéo.",
      "Chuyển sang tab 'Lịch sử của tôi' để xem lại các đoạn đã sửa hoặc bị Reject kèm lý do.",
    ],
    tips: [
      "Mỗi file chỉ giao cho 1 Annotator để tránh hai người sửa trùng một đoạn.",
    ],
  },
  {
    id: "editor",
    route: "/editor",
    title: "Gán nhãn",
    summary: "Màn hình làm việc chính: nghe audio theo đoạn, sửa transcript, chấm Đúng/Sai ASR và cắt ghép.",
    roles: ["super_admin", "admin", "reviewer", "annotator"],
    guideHash: "rules",
    steps: [
      "Chọn đoạn ở danh sách trái (dùng bộ lọc 'Chỉ Đỏ' để ưu tiên đoạn khó).",
      "Nghe lại bằng nút Phát hoặc Ctrl+Space; có thể bấm trực tiếp vào từng từ ở dòng Gợi ý LLM để phát đoạn âm tương ứng.",
      "Sửa văn bản tại ô 'Bản cuối'. Nếu cần xem/so sánh dạng đọc không dấu câu, mở mục 'Dạng đọc chuẩn hóa'.",
      "Bấm Đúng (Ctrl+Shift+Enter) nếu máy nghe không sai từ nào, hoặc chọn loại lỗi rồi bấm Lưu sửa (Ctrl+Enter).",
      "Gán role cho speaker một lần ở cột phải (áp dụng cho cả file). Khi tất cả đoạn đã xử lý xong, bấm Nộp file.",
    ],
    tips: [
      "Hộp 'Dạng đọc chuẩn hóa' được thu gọn mặc định để màn hình đỡ rối mắt.",
      "Bản nháp được tự lưu tạm và hiển thị thời điểm lưu gần nhất trên thanh tiêu đề.",
    ],
    shortcuts: [
      { keys: "Ctrl+Space", action: "Phát / dừng đoạn hiện tại" },
      { keys: "Ctrl+Shift+Enter", action: "Đánh Đúng & sang đoạn kế" },
      { keys: "Ctrl+Enter", action: "Lưu Sai – đã sửa & sang đoạn kế" },
      { keys: "Ctrl+K / Ctrl+M", action: "Tách đoạn / Ghép với đoạn kế cùng speaker" },
      { keys: "Ctrl+Alt+N", action: "Tạo đoạn mới từ vùng chọn" },
      { keys: "Ctrl+Delete", action: "Loại đoạn (không phải tiếng nói)" },
    ],
    warning: "Tránh dùng Ctrl+Shift+N (bị Chrome/Edge mở cửa sổ ẩn danh). Mặc định tạo đoạn là Ctrl+Alt+N. Nếu gõ tiếng Việt bằng Unikey/EVKey bị nuốt phím, hãy kiểm tra bảng phím tắt ở trang /guide.",
  },
  {
    id: "review",
    route: "/review",
    title: "Duyệt nhãn",
    summary: "Kiểm tra diff 2 dòng giữa bản ASR gốc và bản Annotator sửa; hỗ trợ Sửa nhanh & Approve, Reject kèm lý do, và tab Điều phối & Mở khóa cho Admin.",
    roles: ["super_admin", "admin", "reviewer"],
    guideHash: "rules",
    steps: [
      "Chọn chế độ so sánh: 'So với ASR gốc', 'Dạng đọc' hoặc 'So với LLM' để kiểm tra phần tô đỏ gạch ngang (xóa) và xanh lá (thêm).",
      "Nhấn A để Duyệt; nếu chỉ sai chính tả nhỏ, sửa trực tiếp ở ô Chỉnh sửa nhanh rồi bấm Lưu & Duyệt (hệ thống giữ nguyên bản cũ của Annotator).",
      "Nếu cần trả lại, chọn nhanh lỗi thường gặp hoặc nhập lý do cụ thể rồi nhấn R để Trả lại (đoạn quay về hàng đợi của Annotator).",
      "Admin/Super admin dùng tab 'Phân công duyệt' để chọn Reviewer, mở rộng từng file để tích chọn đoạn cần duyệt hoặc bấm 'Chia đều tự động' (cân bằng theo tổng tích lũy), xem tiến độ theo Reviewer/Annotator và mở lại đoạn đã khóa.",
    ],
    tips: [
      "Hệ thống chặn tự duyệt ở tầng API cho MỌI vai trò (kể cả Admin/Super admin không duyệt đoạn chính mình sửa).",
    ],
    shortcuts: [
      { keys: "Ctrl+Space", action: "Phát / dừng đoạn đang duyệt" },
      { keys: "A", action: "Approve & sang đoạn tiếp" },
      { keys: "R", action: "Reject (bắt buộc có lý do)" },
    ],
    warning: "Nếu tỉ lệ Reject của một Annotator trên file vượt 20%, hệ thống tự động kéo 100% đoạn còn lại của riêng Annotator đó trên file lên duyệt (không phạt lây Annotator khác).",
  },
  {
    id: "projects",
    route: "/projects",
    title: "Quản lý Project",
    summary: "Cấu hình nhãn role/tag, tham số cắt đoạn VAD, tỉ lệ lấy mẫu duyệt và chọn model cục bộ.",
    roles: ["super_admin", "admin"],
    guideHash: "screens",
    steps: [
      "Chọn mục đích dữ liệu (STT, Diarization; TTS sẽ kích hoạt ở v1.1).",
      "Định nghĩa danh sách Role (tự gắn phím Alt+1..9) và Tag đoạn.",
      "Chỉnh ngưỡng cắt VAD và tỉ lệ lấy mẫu Đỏ/Vàng/Xanh rồi bấm Lưu thay đổi.",
    ],
    tips: [
      "Đổi ngưỡng cắt VAD chỉ áp dụng cho file upload mới hoặc khi admin bấm chạy lại bước cắt đoạn.",
    ],
  },
  {
    id: "files",
    route: "/files",
    title: "File & Giao việc",
    summary: "Nhập dữ liệu, theo dõi 6 bước pipeline và phân công Annotator theo từng đoạn thoại đã cắt.",
    roles: ["super_admin", "admin"],
    guideHash: "screens",
    steps: [
      "Kéo thả file lẻ hoặc cả thư mục vào khung Thêm file (bấm 'Hướng dẫn Server / MinIO' để xem lệnh copy/rsync, mc mirror & CLI sync khi đẩy dữ liệu lớn).",
      "Trong tab 'Theo file': tích chọn file (có thể Chọn tất cả hoặc nhập STT như 1-5, 8) để gộp vào thư mục, đổi tên/gỡ nhóm thư mục, hoặc mở rộng thanh Phân công để chọn từng đoạn lẻ.",
      "Chế độ 'Tất cả đoạn': lọc phẳng theo file, người phụ trách (gồm Chưa giao), ưu tiên Đỏ/Vàng/Xanh hoặc từ khóa ASR để giao trực tiếp.",
      "Chọn 1 hoặc nhiều Annotator ở thanh xanh phía trên rồi bấm Giao việc / Chia đều / San đều phần còn lại.",
    ],
    tips: [
      "Đoạn đã làm hoặc đã chấm verdict luôn được bảo vệ, không bị ghi đè khi phân lại.",
      "Video xử lý theo chế độ extract-only để không nhân đôi file nặng.",
    ],
    warning: "Không chạy lại bước cắt đoạn (VAD) trên file đã có người gán nhãn sửa — hệ thống sẽ chặn bằng mã lỗi 409.",
  },
  {
    id: "exports",
    route: "/exports",
    title: "Export dữ liệu",
    summary: "Xuất dataset chuẩn hóa (STT JSONL, Diarization RTTM+UEM, CSV đánh giá ASR) kèm manifest.json.",
    roles: ["super_admin", "admin"],
    guideHash: "screens",
    steps: [
      "Chọn loại export cần xuất: STT, Diarization hoặc Đánh giá ASR.",
      "Kiểm tra bộ lọc mặc định (loại tag 'thông tin cá nhân', chia train/val/test theo file).",
      "Xem trước manifest.json ở cột phải trước khi bấm Tạo snapshot export.",
    ],
    tips: [
      "Export STT tương thích trực tiếp với NeMo và Hugging Face datasets.load_dataset('json', ...).",
    ],
    warning: "Luôn giữ tùy chọn chia train/val/test theo file (không chia theo đoạn) để tránh rò rỉ speaker giữa tập huấn luyện và kiểm thử.",
  },
  {
    id: "accounts",
    route: "/accounts",
    title: "Tài khoản & Phân quyền",
    summary: "Quản lý tài khoản toàn cục và phân một tài khoản vào nhiều project với vai trò khác nhau.",
    roles: ["super_admin", "admin"],
    guideHash: "screens",
    steps: [
      "Super admin bấm 'Tạo tài khoản', có thể phân luôn vào 1 hoặc nhiều project ngay lúc tạo hoặc để trống rồi gán sau.",
      "Bấm 'Phân project' (hoặc bấm trực tiếp vào chip project trên dòng tài khoản) để mở Drawer và chọn vai trò riêng cho từng project.",
      "Dùng bộ lọc theo project, vai trò và trạng thái để nhanh chóng tìm tài khoản chưa gán project hoặc đã khóa.",
    ],
    tips: [
      "Một tài khoản có thể làm Admin ở Project A, Reviewer ở Project B và Annotator ở Project C.",
      "Admin project chỉ sửa được các project mình quản trị và không thay đổi được vai trò Admin.",
    ],
  },
  {
    id: "admin",
    route: "/admin",
    title: "Model & Audit log",
    summary: "Theo dõi trạng thái runtime các model cục bộ/API và tra cứu Audit log theo múi giờ GMT+7.",
    roles: ["super_admin", "admin"],
    guideHash: "screens",
    steps: [
      "Tab Trạng thái Model: kiểm tra trạng thái sẵn sàng của VAD, ASR, Diarization và LLM.",
      "Tab Audit log: lọc thao tác sửa, duyệt, phân quyền, export để truy vết (hiển thị theo giờ Việt Nam GMT+7).",
    ],
    tips: [
      "Để tạo, khóa hoặc phân đa project cho tài khoản, hãy mở trang Tài khoản & Phân quyền (/accounts).",
    ],
  },
];

export const PRIORITY_RULES: PriorityRule[] = [
  {
    key: "red",
    label: "Ưu tiên Đỏ",
    dotClass: "priority-dot--red",
    bg: "#FEF2F2",
    border: "#FCA5A5",
    criteria: "Confidence trung bình < 0,6, HOẶC bản LLM bị loại (> 15% WER lệch ASR), HOẶC có nói chồng (overlap), HOẶC SNR < 10 dB.",
    action: "Nghe kỹ toàn bộ đoạn, kiểm tra từ khó/chồng tiếng và lấy mẫu duyệt mặc định 100%.",
  },
  {
    key: "yellow",
    label: "Ưu tiên Vàng",
    dotClass: "priority-dot--yellow",
    bg: "#FFFBEB",
    border: "#FCD34D",
    criteria: "Có từ confidence thấp (< 0,5) hoặc LLM đã sửa/chuẩn hóa một số từ/số (ví dụ 'mười năm' → '15/3').",
    action: "Chú ý các từ được tô vàng hoặc gạch sóng đỏ; lấy mẫu duyệt mặc định 30%.",
  },
  {
    key: "green",
    label: "Ưu tiên Xanh",
    dotClass: "priority-dot--green",
    bg: "#F0FDF4",
    border: "#86EFAC",
    criteria: "Confidence trung bình ≥ 0,8, mọi từ ≥ 0,5 và LLM chỉ đổi dấu câu hoặc chữ hoa.",
    action: "Nghe lướt nhanh; nếu đúng hết thì bấm Đúng (Ctrl+Shift+Enter). Lấy mẫu duyệt mặc định 10%.",
  },
];

export const SHORTCUT_ITEMS: ShortcutItem[] = [
  { keys: "Ctrl+Space", action: "Phát / dừng đoạn đang chọn (có playhead chạy trực tiếp)", group: "Editor — Phát & Cắt ghép" },
  { keys: "Ctrl+Shift+Enter", action: "Đánh dấu Đúng (theo quy tắc v3) & sang đoạn kế", group: "Editor — Chấm & Sửa" },
  { keys: "Ctrl+Enter", action: "Lưu bản sửa, đánh Sai – đã sửa & sang đoạn kế", group: "Editor — Chấm & Sửa" },
  { keys: "Ctrl+K", action: "Tách đoạn tại giữa đoạn (hoặc vị trí con trỏ phát)", group: "Editor — Phát & Cắt ghép" },
  { keys: "Ctrl+M", action: "Ghép với đoạn kế tiếp cùng speaker", group: "Editor — Phát & Cắt ghép", note: "Bị chặn nếu 2 đoạn khác speaker" },
  { keys: "Ctrl+Alt+N", action: "Tạo đoạn mới từ vùng chọn", group: "Editor — Phát & Cắt ghép", note: "Thay Ctrl+Shift+N vì trình duyệt giữ phím ẩn danh" },
  { keys: "Ctrl+Delete", action: "Đánh dấu Loại bỏ (không phải tiếng nói)", group: "Editor — Phát & Cắt ghép" },
  { keys: "Alt+1 / 2 / 3", action: "Gán nhanh Role thứ 1–3 cho speaker của đoạn", group: "Editor — Chấm & Sửa", note: "Áp dụng cho toàn bộ đoạn của speaker đó trong file" },
  { keys: "Ctrl+[ / Ctrl+]", action: "Lùi / tiến 1 giây", group: "Editor — Phát & Cắt ghép" },
  { keys: "Ctrl+↑ / Ctrl+↓", action: "Tăng / giảm tốc độ phát (0,5×–2,0×)", group: "Editor — Phát & Cắt ghép" },
  { keys: "A", action: "Approve đoạn đang duyệt & chuyển tiếp", group: "Duyệt chéo", note: "Chỉ hoạt động khi không đặt con trỏ trong ô nhập liệu" },
  { keys: "R", action: "Reject đoạn đang duyệt (bắt buộc nhập lý do)", group: "Duyệt chéo" },
  { keys: "Shift+?", action: "Mở / đóng bảng hướng dẫn nhanh theo màn hình hiện tại", group: "Toàn hệ thống" },
];

export const FAQ_ITEMS: FaqItem[] = [
  {
    tag: "Quy tắc v3",
    question: "Nút 'Đúng' lấy văn bản nào làm bản cuối?",
    answer: "Chỉ bấm Đúng khi bản ASR không sai từ nào (bỏ qua dấu câu và chữ hoa). Nếu dòng LLM chỉ đổi dấu câu/chữ hoa thì hệ thống lưu dòng LLM (đẹp, có dấu câu). Nếu LLM có sửa/thay đổi từ ngữ thì hệ thống giữ nguyên dòng ASR gốc.",
  },
  {
    tag: "Lỗi 409",
    question: "Tại sao lưu đoạn hoặc chạy lại VAD bị báo lỗi 409?",
    answer: "HTTP 409 xảy ra trong 3 trường hợp: (1) Bạn gửi lên version cũ của đoạn đã được cập nhật trước đó (hãy tải lại đoạn), (2) Bạn ghép 2 đoạn khác speaker, hoặc (3) Admin chạy lại bước cắt đoạn VAD trên file đã có người gán nhãn sửa (bị chặn để tránh mất công sửa).",
  },
  {
    tag: "Lỗi 403",
    question: "Tại sao Reviewer không duyệt được một số đoạn?",
    answer: "Hệ thống bắt buộc quy tắc không tự duyệt (reviewer_id ≠ last_editor_id) và phân quyền theo file được giao ở tầng API. Đoạn do chính bạn sửa sẽ được giao cho một Reviewer khác.",
  },
  {
    tag: "Phím tắt",
    question: "Phím tắt không ăn hoặc mở cửa sổ mới trên Windows?",
    answer: "Chrome/Edge chiếm tổ hợp Ctrl+Shift+N để mở cửa sổ ẩn danh nên công cụ đặt mặc định Tạo đoạn là Ctrl+Alt+N. Với bộ gõ Unikey/EVKey, một số phím Alt+số có thể xung đột — khuyến nghị chuyển sang chế độ gõ tiếng Anh khi chỉ dùng phím tắt hoặc đổi phím tắt trong phần cài đặt cá nhân (bản v1.0).",
  },
  {
    tag: "Nhập dữ liệu",
    question: "Người vận hành trên server đẩy hàng chục GB video/audio vào bằng cách nào?",
    answer: "Có 2 cách hàng loạt không đi qua RAM của FastAPI: (1) Copy/rsync vào thư mục Drop-zone (/srv/voicelabel/incoming/<project_id>/) rồi bấm Sync trên màn File hoặc chạy CLI `sync_ingest dropzone`; (2) Chạy `mc mirror` vào bucket MinIO `incoming/<project_id>/` (tự động nhận qua Webhook hoặc bấm 'Sync từ MinIO'). Video được xử lý extract-only (ffmpeg -vn) để chỉ lưu audio.",
  },
  {
    tag: "Bảo mật & Export",
    question: "Tag 'thông tin cá nhân' có tác dụng gì?",
    answer: "Để tuân thủ bảo mật dữ liệu y tế (NĐ 13/2023), mọi đoạn gắn tag 'thông tin cá nhân' mặc định bị loại khỏi file export STT/TTS. Ngoài ra audio được phục vụ nội bộ qua presigned URL hết hạn sau 15 phút.",
  },
];
