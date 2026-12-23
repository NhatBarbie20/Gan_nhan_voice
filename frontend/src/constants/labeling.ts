export const ERROR_TYPE_OPTIONS = [
  { key: "sai_tu", label: "Sai từ" },
  { key: "thieu_tu", label: "Thiếu từ" },
  { key: "thua_tu", label: "Thừa từ" },
  { key: "sai_dau_thanh", label: "Sai dấu thanh" },
  { key: "sai_phu_am", label: "Sai phụ âm l/n" },
  { key: "sai_ten_rieng", label: "Sai tên riêng" },
] as const;

export const ERROR_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  ERROR_TYPE_OPTIONS.map((item) => [item.key, item.label]),
);

export const SEGMENT_TAG_OPTIONS = [
  "nhiễu nền",
  "nói chồng",
  "không nghe rõ",
  "có nhạc",
  "không dùng TTS",
  "thông tin cá nhân",
] as const;

export const SPEAKER_ROLE_OPTIONS = [
  { key: "bac_si", label: "Bác sĩ", shortcut: "Alt+1", color: "#0891B2" },
  { key: "benh_nhan", label: "Bệnh nhân", shortcut: "Alt+2", color: "#D97706" },
  { key: "nguoi_nha", label: "Người nhà", shortcut: "Alt+3", color: "#16A34A" },
] as const;
