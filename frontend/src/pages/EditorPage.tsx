import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  LeftOutlined,
  MergeCellsOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  RightOutlined,
  SaveOutlined,
  ScissorOutlined,
  SendOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Input,
  Progress,
  Row,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import WaveSurfer from "wavesurfer.js";

import { useRolePreview } from "../context/RolePreviewContext";
import {
  ERROR_TYPE_OPTIONS,
  SAMPLE_SEGMENTS,
  SEGMENT_TAG_OPTIONS,
  SPEAKER_ROLE_OPTIONS,
  type MockSegment,
} from "../mocks/sampleData";

type LocalStatus = "todo" | "editing" | "correct" | "incorrect" | "discarded";
type SegmentFilter = "all" | "red" | "pending";

interface EditorSegment extends MockSegment {
  localStatus: LocalStatus;
  finalText: string;
  errorTypes: string[];
}

const PRIORITY_TEXT: Record<MockSegment["priority"], string> = {
  red: "Đỏ",
  yellow: "Vàng",
  green: "Xanh",
};

const STATUS_BADGE: Record<LocalStatus, { label: string; color: string }> = {
  todo: { label: "Chưa làm", color: "default" },
  editing: { label: "Đang sửa", color: "processing" },
  correct: { label: "Đúng", color: "success" },
  incorrect: { label: "Đã sửa", color: "warning" },
  discarded: { label: "Loại bỏ", color: "error" },
};

const SYNTH_WAVE_BARS = [
  16, 28, 42, 31, 14, 52, 64, 48, 22, 18, 36, 58, 72, 66, 44, 29, 15, 24, 48, 60,
  52, 35, 19, 12, 38, 62, 70, 58, 40, 22, 32, 46, 28, 14, 44, 68, 56, 36, 20, 48,
  62, 54, 30, 18, 26, 50, 66, 42, 24, 16, 34, 58, 64, 40, 22, 30,
];

function normalizeForWordCheck(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, "0")}.${d}`;
}

function makeInitialSegments(): EditorSegment[] {
  return SAMPLE_SEGMENTS.map((seg) => ({
    ...seg,
    localStatus:
      seg.id === "seg_00011" ? "correct" : seg.id === "seg_00012" ? "editing" : "todo",
    finalText: seg.llmText,
    errorTypes: seg.id === "seg_00012" ? ["sai_phu_am"] : [],
  }));
}

export default function EditorPage() {
  const { notify, setHelpOpen } = useRolePreview();
  const waveformContainerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);

  const [segments, setSegments] = useState<EditorSegment[]>(makeInitialSegments);
  const [filter, setFilter] = useState<SegmentFilter>("all");
  const [selectedId, setSelectedId] = useState("seg_00012");
  const [speed, setSpeed] = useState(1.0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playProgress, setPlayProgress] = useState(0.32); // 0..1 inside selected segment
  const [lastSaved, setLastSaved] = useState("Chưa lưu nháp");

  // Keep wavesurfer.js v7 mounted ready for live MinIO presigned stream in Sprint 1
  useEffect(() => {
    if (!waveformContainerRef.current) return;
    const ws = WaveSurfer.create({
      container: waveformContainerRef.current,
      height: 0,
      waveColor: "#0891B2",
      progressColor: "#0E7490",
      normalize: true,
    });
    wsRef.current = ws;
    return () => {
      ws.destroy();
      wsRef.current = null;
    };
  }, []);

  const currentIdx = useMemo(
    () => Math.max(0, segments.findIndex((s) => s.id === selectedId)),
    [segments, selectedId],
  );
  const current = segments[currentIdx] ?? segments[0];

  const counts = useMemo(() => {
    const done = segments.filter(
      (s) => s.localStatus === "correct" || s.localStatus === "incorrect" || s.localStatus === "discarded",
    ).length;
    const red = segments.filter((s) => s.priority === "red").length;
    const pending = segments.length - done;
    return { total: segments.length, done, red, pending, pct: Math.round((done / Math.max(1, segments.length)) * 100) };
  }, [segments]);

  const visibleSegments = useMemo(() => {
    if (filter === "red") return segments.filter((s) => s.priority === "red");
    if (filter === "pending") {
      return segments.filter((s) => s.localStatus === "todo" || s.localStatus === "editing");
    }
    return segments;
  }, [segments, filter]);

  // Animated mock playhead when playing
  useEffect(() => {
    if (!isPlaying) return;
    const duration = Math.max(1, current.endSec - current.startSec);
    const timer = window.setInterval(() => {
      setPlayProgress((prev) => {
        const next = prev + (0.1 * speed) / duration;
        return next >= 1 ? 0 : next;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPlaying, speed, current.startSec, current.endSec]);

  const selectSegment = useCallback((seg: EditorSegment) => {
    setSelectedId(seg.id);
    setPlayProgress(0);
  }, []);

  const advanceNext = useCallback(
    (list: EditorSegment[], fromId: string) => {
      const idx = list.findIndex((s) => s.id === fromId);
      const nextUnfinished = list.find(
        (s, i) => i > idx && (s.localStatus === "todo" || s.localStatus === "editing"),
      );
      const fallback = list[idx + 1] ?? list[idx];
      const target = nextUnfinished ?? fallback;
      if (target) {
        setSelectedId(target.id);
        setPlayProgress(0);
      }
    },
    [],
  );

  const updateCurrent = useCallback(
    (patch: Partial<EditorSegment>) => {
      setSegments((prev) => prev.map((s) => (s.id === current.id ? { ...s, ...patch } : s)));
    },
    [current.id],
  );

  const handleSaveDraft = useCallback(() => {
    const now = new Date();
    const stamp = now.toTimeString().slice(0, 8);
    setLastSaved(`Đã lưu nháp ${stamp}`);
    notify("info", `Đã lưu nháp đoạn #${current.index} (${stamp})`);
  }, [current.index, notify]);

  const handleCorrect = useCallback(() => {
    const punctOnly =
      normalizeForWordCheck(current.asrText) === normalizeForWordCheck(current.llmText);
    const finalText = punctOnly ? current.llmText : current.asrText;
    const updated = segments.map((s) =>
      s.id === current.id
        ? { ...s, finalText, localStatus: "correct" as LocalStatus, errorTypes: [], version: s.version + 1 }
        : s,
    );
    setSegments(updated);
    notify(
      "success",
      punctOnly
        ? `Đoạn #${current.index}: Đúng (giữ dấu câu bản LLM theo quy tắc v3)`
        : `Đoạn #${current.index}: Đúng (giữ nguyên bản ASR vì LLM có đổi từ)`,
    );
    advanceNext(updated, current.id);
  }, [current, segments, notify, advanceNext]);

  const handleIncorrect = useCallback(() => {
    const updated = segments.map((s) =>
      s.id === current.id
        ? { ...s, localStatus: "incorrect" as LocalStatus, version: s.version + 1 }
        : s,
    );
    setSegments(updated);
    notify(
      "warning",
      `Đoạn #${current.index}: Đã lưu & đánh Sai – đã sửa (${current.errorTypes.length} loại lỗi)`,
    );
    advanceNext(updated, current.id);
  }, [current, segments, notify, advanceNext]);

  const handleDiscard = useCallback(() => {
    const updated = segments.map((s) =>
      s.id === current.id ? { ...s, localStatus: "discarded" as LocalStatus } : s,
    );
    setSegments(updated);
    notify("info", `Đã loại bỏ đoạn #${current.index} (không phải tiếng nói)`);
    advanceNext(updated, current.id);
  }, [current.id, current.index, segments, notify, advanceNext]);

  const handleSplit = useCallback(() => {
    const mid = (current.startSec + current.endSec) / 2;
    const words = current.finalText.trim().split(/\s+/);
    const splitAt = Math.max(1, Math.floor(words.length / 2));
    const leftText = words.slice(0, splitAt).join(" ");
    const rightText = words.slice(splitAt).join(" ") || leftText;
    const newId = `seg_split_${Date.now()}`;

    const leftSeg: EditorSegment = {
      ...current,
      endSec: mid,
      timeRange: `${formatClock(current.startSec)}–${formatClock(mid)}`,
      finalText: leftText,
      llmText: leftText,
      localStatus: "editing",
      version: current.version + 1,
    };
    const rightSeg: EditorSegment = {
      ...current,
      id: newId,
      index: current.index + 0.5,
      startSec: mid,
      timeRange: `${formatClock(mid)}–${formatClock(current.endSec)}`,
      finalText: rightText,
      llmText: rightText,
      localStatus: "editing",
      version: 1,
      errorTypes: [],
    };
    setSegments((prev) => prev.flatMap((s) => (s.id === current.id ? [leftSeg, rightSeg] : [s])));
    notify("success", `Đã tách đoạn #${current.index} thành 2 đoạn mới ở trạng thái Đang sửa`);
  }, [current, notify]);

  const handleMerge = useCallback(() => {
    const next = segments[currentIdx + 1];
    if (!next) {
      notify("warning", "Không có đoạn kế tiếp để ghép.");
      return;
    }
    if (next.speakerLocal !== current.speakerLocal) {
      notify(
        "error",
        `Không thể ghép khác speaker (${current.speakerLocal} ≠ ${next.speakerLocal}). Hệ thống chặn theo quy tắc v3.`,
      );
      return;
    }
    const merged: EditorSegment = {
      ...current,
      endSec: next.endSec,
      timeRange: `${formatClock(current.startSec)}–${formatClock(next.endSec)}`,
      finalText: `${current.finalText} ${next.finalText}`.trim(),
      asrText: `${current.asrText} ${next.asrText}`.trim(),
      llmText: `${current.llmText} ${next.llmText}`.trim(),
      localStatus: "editing",
      version: current.version + 1,
    };
    setSegments((prev) =>
      prev.filter((s) => s.id !== next.id).map((s) => (s.id === current.id ? merged : s)),
    );
    notify("success", `Đã ghép đoạn #${current.index} và #${next.index} (cùng ${current.speakerLocal})`);
  }, [current, currentIdx, segments, notify]);

  const handleCreate = useCallback(() => {
    const newId = `seg_new_${Date.now()}`;
    const startSec = current.endSec + 0.5;
    const endSec = startSec + 3.0;
    const created: EditorSegment = {
      id: newId,
      index: Math.max(...segments.map((s) => Math.floor(s.index))) + 1,
      timeRange: `${formatClock(startSec)}–${formatClock(endSec)}`,
      startSec,
      endSec,
      speakerLocal: current.speakerLocal,
      speakerRole: current.speakerRole,
      priority: "yellow",
      statusLabel: "Đang sửa",
      localStatus: "editing",
      asrText: "(đoạn mới tạo từ vùng chọn)",
      llmText: "",
      finalText: "",
      textSpoken: "",
      changedWords: [],
      lowConfWords: [],
      tags: [],
      note: "",
      snrDb: 20.0,
      version: 1,
      errorTypes: [],
    };
    setSegments((prev) => [...prev, created]);
    setSelectedId(newId);
    notify("success", `Đã tạo đoạn mới #${created.index} (từ Ctrl+Alt+N)`);
  }, [current, segments, notify]);

  const handleRoleChange = useCallback(
    (newRole: string) => {
      setSegments((prev) =>
        prev.map((s) =>
          s.speakerLocal === current.speakerLocal ? { ...s, speakerRole: newRole } : s,
        ),
      );
      notify("success", `Đã áp role "${newRole}" cho toàn bộ đoạn của ${current.speakerLocal}`);
    },
    [current.speakerLocal, notify],
  );

  const handleSubmitFile = () => {
    if (counts.pending > 0) {
      notify(
        "warning",
        `Còn ${counts.pending} đoạn chưa chấm Đúng/Sai hoặc Loại bỏ. Hãy hoàn thành trước khi nộp file.`,
      );
      return;
    }
    notify("success", "Đã nộp file aud_0042.wav! Hệ thống đang lấy mẫu gửi duyệt chéo (Đỏ 100%, Vàng 30%, Xanh 10%).");
  };

  // Real keyboard shortcuts with preventDefault() (tested pattern for Windows Chrome/Edge)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = target?.tagName === "TEXTAREA" || target?.tagName === "INPUT";

      if (e.ctrlKey && e.code === "Space") {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.ctrlKey && e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        handleCorrect();
      } else if (e.ctrlKey && !e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        handleIncorrect();
      } else if (e.ctrlKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleSplit();
      } else if (e.ctrlKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        handleMerge();
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleCreate();
      } else if (e.ctrlKey && e.key === "Delete") {
        e.preventDefault();
        handleDiscard();
      } else if (e.ctrlKey && e.key === "[") {
        e.preventDefault();
        setPlayProgress((p) => Math.max(0, p - 0.15));
      } else if (e.ctrlKey && e.key === "]") {
        e.preventDefault();
        setPlayProgress((p) => Math.min(1, p + 0.15));
      } else if (e.ctrlKey && e.key === "ArrowUp") {
        e.preventDefault();
        setSpeed((s) => Math.min(2.0, Number((s + 0.25).toFixed(2))));
      } else if (e.ctrlKey && e.key === "ArrowDown") {
        e.preventDefault();
        setSpeed((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
      } else if (e.altKey && ["1", "2", "3"].includes(e.key) && !inField) {
        e.preventDefault();
        const roleOpt = SPEAKER_ROLE_OPTIONS[Number(e.key) - 1];
        if (roleOpt) handleRoleChange(roleOpt.label);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleCorrect,
    handleIncorrect,
    handleSplit,
    handleMerge,
    handleCreate,
    handleDiscard,
    handleRoleChange,
  ]);

  const currentSec = current.startSec + playProgress * (current.endSec - current.startSec);

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      {/* Clean file header with live completion progress */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <Space wrap size={12}>
          <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
            <span className="mono">aud_0042.wav</span>
          </h1>
          <Space size={8} style={{ minWidth: 180 }}>
            <Progress percent={counts.pct} size="small" style={{ width: 110, margin: 0 }} strokeColor="#0891B2" showInfo={false} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Xong {counts.done}/{counts.total} đoạn
            </Typography.Text>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {lastSaved}
          </Typography.Text>
        </Space>

        <Space wrap size={8}>
          <Button
            size="small"
            icon={<LeftOutlined />}
            disabled={currentIdx === 0}
            onClick={() => selectSegment(segments[currentIdx - 1])}
            aria-label="Đoạn trước"
          />
          <Button
            size="small"
            icon={<RightOutlined />}
            disabled={currentIdx >= segments.length - 1}
            onClick={() => selectSegment(segments[currentIdx + 1])}
            aria-label="Đoạn sau"
          />
          <Button size="small" icon={<QuestionCircleOutlined />} onClick={() => setHelpOpen(true)}>
            Phím tắt
          </Button>
          <Button size="small" icon={<SaveOutlined />} onClick={handleSaveDraft}>
            Lưu nháp
          </Button>
          <Button type="primary" size="small" icon={<SendOutlined />} onClick={handleSubmitFile}>
            Nộp file ({counts.pending > 0 ? `còn ${counts.pending}` : "sẵn sàng"})
          </Button>
        </Space>
      </div>

      {/* Top region: Waveform + clean toolbar */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <div ref={waveformContainerRef} aria-hidden="true" style={{ display: "none" }} />
        <div
          aria-label="Vùng waveform và các đoạn speaker"
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${Math.min(segments.length, 6)}, minmax(110px, 1fr))`,
            gap: 6,
            padding: 8,
            background: "#F8FAFC",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-border)",
            overflowX: "auto",
          }}
        >
          {segments.map((seg, i) => {
            const active = seg.id === current.id;
            const color = seg.speakerLocal === "SPK_2" ? "var(--spk-1)" : "var(--spk-2)";
            return (
              <button
                key={seg.id}
                type="button"
                className="wave-seg-btn"
                onClick={() => selectSegment(seg)}
                style={{
                  border: active ? `2px solid ${color}` : "1px solid #CBD5E1",
                  borderRadius: 6,
                  padding: "5px 8px",
                  background: active ? "var(--color-primary-tint)" : "#FFFFFF",
                  cursor: "pointer",
                  textAlign: "left",
                }}
              >
                {active && (
                  <span
                    className="wave-playhead"
                    style={{ left: `${Math.min(98, Math.max(2, playProgress * 100))}%` }}
                    aria-hidden="true"
                  />
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 4 }}>
                  <span className={`priority-dot priority-dot--${seg.priority}`} aria-hidden="true" />
                  <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                    #{seg.index} · {seg.speakerLocal}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 2, height: 28 }}>
                  {SYNTH_WAVE_BARS.slice((i * 11) % 36, ((i * 11) % 36) + 16).map((h, idx) => (
                    <span
                      key={idx}
                      aria-hidden="true"
                      style={{
                        flex: 1,
                        height: `${Math.max(18, h)}%`,
                        background: active ? color : "#94A3B8",
                        borderRadius: 2,
                      }}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        {/* Clean concise toolbar with tooltips instead of verbose text */}
        <div
          role="toolbar"
          aria-label="Điều khiển phát âm thanh và cắt ghép đoạn"
          className="editor-toolbar"
          style={{ marginTop: 8 }}
        >
          <Tooltip title="Phát / Dừng đoạn đang chọn (Ctrl+Space)">
            <Button
              size="small"
              type={isPlaying ? "primary" : "default"}
              icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
              aria-pressed={isPlaying}
              onClick={() => setIsPlaying((p) => !p)}
            >
              {isPlaying ? "Dừng" : "Phát"}
            </Button>
          </Tooltip>
          <span className="mono" style={{ fontSize: 12, padding: "0 4px" }}>
            {formatClock(currentSec)} / {formatClock(current.endSec)}
          </span>
          <Select
            size="small"
            aria-label="Tốc độ phát"
            value={speed}
            onChange={setSpeed}
            style={{ width: 80 }}
            options={[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((v) => ({
              value: v,
              label: `${String(v).replace(".", ",")}×`,
            }))}
          />
          <span role="separator" aria-orientation="vertical" className="toolbar-sep" />
          <Tooltip title="Tách đoạn tại giữa đoạn (Ctrl+K)">
            <Button size="small" icon={<ScissorOutlined />} onClick={handleSplit}>
              Tách
            </Button>
          </Tooltip>
          <Tooltip title="Ghép với đoạn kế cùng speaker (Ctrl+M)">
            <Button size="small" icon={<MergeCellsOutlined />} onClick={handleMerge}>
              Ghép
            </Button>
          </Tooltip>
          <Tooltip title="Tạo đoạn mới từ vùng chọn (Ctrl+Alt+N)">
            <Button size="small" icon={<PlusOutlined />} onClick={handleCreate}>
              Tạo mới
            </Button>
          </Tooltip>
          <Tooltip title="Loại bỏ đoạn không phải tiếng nói (Ctrl+Delete)">
            <Button size="small" danger icon={<DeleteOutlined />} onClick={handleDiscard}>
              Loại bỏ
            </Button>
          </Tooltip>
          <Typography.Text type="secondary" style={{ fontSize: 11, marginLeft: "auto" }}>
            <kbd className="kbd-key">Ctrl+Space</kbd> phát · <kbd className="kbd-key">Shift+?</kbd> trợ giúp
          </Typography.Text>
        </div>
      </Card>

      {/* 3-Column body */}
      <Row gutter={[12, 12]}>
        {/* Left: Segment list */}
        <Col xs={24} lg={6}>
          <Card size="small" title={`Danh sách đoạn (${visibleSegments.length})`} style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Segmented<SegmentFilter>
              block
              size="small"
              value={filter}
              onChange={setFilter}
              style={{ marginBottom: 10 }}
              options={[
                { label: `Tất cả (${counts.total})`, value: "all" },
                { label: `Đỏ (${counts.red})`, value: "red" },
                { label: `Chưa xong (${counts.pending})`, value: "pending" },
              ]}
            />
            <Space direction="vertical" size={6} style={{ width: "100%" }}>
              {visibleSegments.map((seg) => {
                const active = seg.id === current.id;
                const badge = STATUS_BADGE[seg.localStatus];
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => selectSegment(seg)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "8px 10px",
                      borderRadius: "var(--radius-sm)",
                      border: active
                        ? "1.5px solid var(--color-primary)"
                        : "1px solid var(--color-border)",
                      background: active ? "var(--color-primary-tint)" : "#FFFFFF",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className={`priority-dot priority-dot--${seg.priority}`} aria-hidden="true" />
                      <span style={{ fontWeight: 600, fontSize: 12 }}>#{seg.index} · {seg.timeRange}</span>
                      <Tag color={badge.color} style={{ marginLeft: "auto", marginInlineEnd: 0, fontSize: 11 }}>
                        {badge.label}
                      </Tag>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 3 }}>
                      {seg.speakerLocal} · {seg.speakerRole} · {PRIORITY_TEXT[seg.priority]}
                    </div>
                  </button>
                );
              })}
              {visibleSegments.length === 0 && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Không có đoạn nào khớp bộ lọc hiện tại.
                </Typography.Text>
              )}
            </Space>
          </Card>
        </Col>

        {/* Center: Clean editing workspace */}
        <Col xs={24} lg={12}>
          <Card size="small" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Space direction="vertical" size={14} style={{ width: "100%" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <Typography.Text strong style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                    Máy nghe (ASR gốc · bản chấm Đúng/Sai)
                  </Typography.Text>
                  <Tag color={current.priority === "red" ? "error" : current.priority === "yellow" ? "warning" : "success"}>
                    Ưu tiên {PRIORITY_TEXT[current.priority]}
                  </Tag>
                </div>
                <div
                  style={{
                    marginTop: 4,
                    padding: "8px 12px",
                    borderRadius: "var(--radius-sm)",
                    background: "#F8FAFC",
                    border: "1px solid var(--color-border)",
                    fontSize: 14,
                  }}
                >
                  {current.asrText}
                </div>
              </div>

              <div>
                <Typography.Text strong style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                  Gợi ý dấu câu (LLM · bấm vào từ để phát âm)
                </Typography.Text>
                <div
                  style={{
                    marginTop: 4,
                    padding: "8px 12px",
                    borderRadius: "var(--radius-sm)",
                    background: "#FFFFFF",
                    border: "1px solid var(--color-border)",
                  }}
                >
                  {current.llmText ? (
                    current.llmText.split(" ").map((word, idx) => {
                      const isChanged = current.changedWords.includes(word);
                      const isLow = current.lowConfWords.includes(word);
                      return (
                        <button
                          key={`${word}-${idx}`}
                          type="button"
                          className={`word-token${isChanged ? " word-token--changed" : ""}${isLow ? " word-token--lowconf" : ""}`}
                          onClick={() => notify("info", `Phát đoạn âm của từ "${word}"`)}
                        >
                          {word}
                        </button>
                      );
                    })
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                      (Chưa có gợi ý LLM — nhập trực tiếp ở ô bên dưới)
                    </Typography.Text>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="final-transcript-input"
                  style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text)" }}
                >
                  Bản cuối (sửa trực tiếp tại đây)
                </label>
                <Input.TextArea
                  id="final-transcript-input"
                  rows={2}
                  value={current.finalText}
                  onChange={(e) => updateCurrent({ finalText: e.target.value })}
                  style={{ marginTop: 4, fontSize: 15 }}
                />
              </div>

              <details className="disclosure-box">
                <summary>Xem dạng đọc chuẩn hóa (dùng tính WER / TTS)</summary>
                <div className="disclosure-body">
                  {current.textSpoken || "(Chưa có dữ liệu chuẩn hóa)"}
                </div>
              </details>

              <Space wrap size={10}>
                <Button
                  type="default"
                  size="large"
                  icon={<CheckOutlined />}
                  onClick={handleCorrect}
                  style={{ borderColor: "var(--priority-green)", color: "#15803D", fontWeight: 600 }}
                >
                  Đúng <kbd className="kbd-key" style={{ marginLeft: 4 }}>Ctrl+Shift+Enter</kbd>
                </Button>
                <Button
                  danger
                  type="primary"
                  size="large"
                  icon={<CloseOutlined />}
                  onClick={handleIncorrect}
                >
                  Sai – đã sửa <kbd className="kbd-key" style={{ marginLeft: 4, color: "#0f172a" }}>Ctrl+Enter</kbd>
                </Button>
              </Space>

              <div>
                <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 6 }}>
                  Chọn loại lỗi nếu máy nghe sai:
                </div>
                <Space wrap size={6}>
                  {ERROR_TYPE_OPTIONS.map((err) => {
                    const active = current.errorTypes.includes(err.key);
                    return (
                      <button
                        key={err.key}
                        type="button"
                        className="chip-btn chip-btn--danger"
                        aria-pressed={active}
                        onClick={() =>
                          updateCurrent({
                            errorTypes: active
                              ? current.errorTypes.filter((k) => k !== err.key)
                              : [...current.errorTypes, err.key],
                          })
                        }
                      >
                        {err.label}
                      </button>
                    );
                  })}
                </Space>
              </div>
            </Space>
          </Card>
        </Col>

        {/* Right: Speaker role, tags, notes, guide link */}
        <Col xs={24} lg={6}>
          <Card size="small" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Space direction="vertical" size={14} style={{ width: "100%" }}>
              <div>
                <label htmlFor="speaker-role-select" style={{ fontSize: 12, fontWeight: 600 }}>
                  Role của {current.speakerLocal} (cả file)
                </label>
                <Select
                  id="speaker-role-select"
                  value={current.speakerRole}
                  onChange={handleRoleChange}
                  style={{ width: "100%", marginTop: 4 }}
                  options={SPEAKER_ROLE_OPTIONS.map((opt) => ({
                    value: opt.label,
                    label: `${opt.label} (${opt.shortcut})`,
                  }))}
                />
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Tag đoạn</div>
                <Space wrap size={6}>
                  {SEGMENT_TAG_OPTIONS.map((tag) => {
                    const active = current.tags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className="chip-btn"
                        aria-pressed={active}
                        onClick={() =>
                          updateCurrent({
                            tags: active
                              ? current.tags.filter((t) => t !== tag)
                              : [...current.tags, tag],
                          })
                        }
                      >
                        {tag}
                      </button>
                    );
                  })}
                </Space>
                {current.tags.includes("thông tin cá nhân") && (
                  <Alert
                    style={{ marginTop: 8 }}
                    type="info"
                    showIcon
                    message="Đoạn này sẽ tự động bị loại khi export STT mặc định."
                  />
                )}
              </div>

              <div>
                <label htmlFor="seg-note-input" style={{ fontSize: 12, fontWeight: 600 }}>
                  Ghi chú cho người duyệt
                </label>
                <Input.TextArea
                  id="seg-note-input"
                  rows={2}
                  value={current.note}
                  onChange={(e) => updateCurrent({ note: e.target.value })}
                  placeholder="Ví dụ: nói nhỏ, có tiếng xe ngoài"
                  style={{ marginTop: 4 }}
                />
              </div>

              <div
                style={{
                  padding: "8px 10px",
                  background: "#F8FAFC",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--color-border)",
                  fontSize: 12,
                }}
              >
                <div className="mono" style={{ color: "var(--color-text-muted)", marginBottom: 6 }}>
                  SNR: {current.snrDb} dB · v{current.version}
                </div>
                <Link to="/guide#rules" style={{ fontWeight: 600 }}>
                  Xem quy tắc Đỏ/Vàng/Xanh &amp; nút Đúng →
                </Link>
              </div>
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
