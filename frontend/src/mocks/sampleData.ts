export interface MockSegment {
  id: string;
  index: number;
  timeRange: string;
  startSec: number;
  endSec: number;
  speakerLocal: string;
  speakerRole: string;
  priority: "red" | "yellow" | "green";
  statusLabel: string;
  asrText: string;
  llmText: string;
  textSpoken: string;
  changedWords: string[];
  lowConfWords: string[];
  tags: string[];
  note: string;
  snrDb: number;
  version: number;
}

export const SAMPLE_SEGMENTS: MockSegment[] = [
  {
    id: "seg_00011",
    index: 11,
    timeRange: "1:40–1:45",
    startSec: 100.0,
    endSec: 105.0,
    speakerLocal: "SPK_1",
    speakerRole: "Bệnh nhân",
    priority: "green",
    statusLabel: "Đúng",
    asrText: "chào bác sĩ hôm nay em thấy đỡ đau hơn hôm qua rồi",
    llmText: "Chào bác sĩ, hôm nay em thấy đỡ đau hơn hôm qua rồi.",
    textSpoken: "chào bác sĩ hôm nay em thấy đỡ đau hơn hôm qua rồi",
    changedWords: [],
    lowConfWords: [],
    tags: [],
    note: "",
    snrDb: 26.8,
    version: 2,
  },
  {
    id: "seg_00012",
    index: 12,
    timeRange: "1:45–1:52",
    startSec: 105.33,
    endSec: 112.17,
    speakerLocal: "SPK_2",
    speakerRole: "Bác sĩ",
    priority: "yellow",
    statusLabel: "Đang sửa",
    asrText: "anh đau từ ngày mười năm tháng ba phải không",
    llmText: "Anh đau từ ngày 15/3 phải không?",
    textSpoken: "anh đau từ ngày mười lăm tháng ba phải không",
    changedWords: ["15/3"],
    lowConfWords: ["15/3"],
    tags: ["không dùng TTS"],
    note: "Bệnh nhân nói nhỏ ở cuối câu",
    snrDb: 24.1,
    version: 3,
  },
  {
    id: "seg_00013",
    index: 13,
    timeRange: "1:52–1:55",
    startSec: 112.45,
    endSec: 115.35,
    speakerLocal: "SPK_1",
    speakerRole: "Bệnh nhân",
    priority: "red",
    statusLabel: "Chưa làm",
    asrText: "vâng đúng rồi em uống paracetamol năm trăm",
    llmText: "Vâng đúng rồi, em uống paracetamol 500.",
    textSpoken: "vâng đúng rồi em uống paracetamol năm trăm",
    changedWords: ["500."],
    lowConfWords: ["paracetamol", "500."],
    tags: ["nói chồng", "nhiễu nền"],
    note: "Có tiếng nói chồng ở 1:52.6–1:53.4",
    snrDb: 9.4,
    version: 1,
  },
  {
    id: "seg_00014",
    index: 14,
    timeRange: "1:56–2:02",
    startSec: 115.85,
    endSec: 122.25,
    speakerLocal: "SPK_2",
    speakerRole: "Bác sĩ",
    priority: "green",
    statusLabel: "Chưa làm",
    asrText: "một ngày mấy viên và uống trước hay sau ăn",
    llmText: "Một ngày mấy viên và uống trước hay sau ăn?",
    textSpoken: "một ngày mấy viên và uống trước hay sau ăn",
    changedWords: [],
    lowConfWords: [],
    tags: [],
    note: "",
    snrDb: 25.0,
    version: 1,
  },
];

export const ERROR_TYPE_OPTIONS = [
  { key: "sai_tu", label: "Sai từ" },
  { key: "thieu_tu", label: "Thiếu từ" },
  { key: "thua_tu", label: "Thừa từ" },
  { key: "sai_dau_thanh", label: "Sai dấu thanh" },
  { key: "sai_phu_am", label: "Sai phụ âm l/n" },
  { key: "sai_ten_rieng", label: "Sai tên riêng" },
];

export const SEGMENT_TAG_OPTIONS = [
  "nhiễu nền",
  "nói chồng",
  "không nghe rõ",
  "có nhạc",
  "không dùng TTS",
  "thông tin cá nhân",
];

export const SPEAKER_ROLE_OPTIONS = [
  { key: "bac_si", label: "Bác sĩ", shortcut: "Alt+1", color: "#0891B2" },
  { key: "benh_nhan", label: "Bệnh nhân", shortcut: "Alt+2", color: "#D97706" },
  { key: "nguoi_nha", label: "Người nhà", shortcut: "Alt+3", color: "#16A34A" },
];

export const PIPELINE_STEPS_STATUS = [
  { key: "normalize", name: "Chuẩn hóa", progress: "48/48", state: "ok" as const },
  { key: "vad", name: "Cắt đoạn", progress: "48/48", state: "ok" as const },
  { key: "diar", name: "Diarization", progress: "45/48", state: "ok" as const },
  { key: "asr", name: "ASR (CPU)", progress: "40/48", state: "ok" as const },
  { key: "llm", name: "LLM", progress: "36/48 · 2 lỗi", state: "error" as const },
  { key: "classify", name: "Phân loại", progress: "36/48", state: "ok" as const },
];
