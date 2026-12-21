import { CheckOutlined, CloseOutlined, LeftOutlined, RightOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Input, Progress, Segmented, Space, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useRolePreview } from "../context/RolePreviewContext";

interface ReviewItem {
  id: string;
  title: string;
  priority: "red" | "yellow" | "green";
  asrBefore: string;
  asrAfter: string;
  llmBefore: string;
  llmAfter: string;
  delWord: string;
  addWord: string;
  note: string;
  decision?: "approve" | "reject";
  reason?: string;
}

const INITIAL_ITEMS: ReviewItem[] = [
  {
    id: "rev_12",
    title: "#12 · SPK_2 · Bác sĩ · 1:45–1:52 · Sai phụ âm l/n",
    priority: "yellow",
    asrBefore: "anh đau từ ngày mười ",
    delWord: "năm",
    asrAfter: " tháng ba phải không",
    llmBefore: "Anh đau từ ngày ",
    addWord: "lăm",
    llmAfter: " (dạng đọc: mười lăm tháng ba) phải không?",
    note: "Bệnh nhân nói nhỏ ở cuối câu",
  },
  {
    id: "rev_13",
    title: "#13 · SPK_1 · Bệnh nhân · 1:52–1:55 · Sai tên thuốc",
    priority: "red",
    asrBefore: "vâng em uống ",
    delWord: "pa ra xê",
    asrAfter: " năm trăm",
    llmBefore: "Vâng em uống ",
    addWord: "paracetamol",
    llmAfter: " 500.",
    note: "Có tiếng nói chồng 1:52.6–1:53.4",
  },
  {
    id: "rev_14",
    title: "#14 · SPK_2 · Bác sĩ · 1:56–2:02 · Khớp ASR",
    priority: "green",
    asrBefore: "một ngày mấy viên và uống trước hay sau ăn",
    delWord: "",
    asrAfter: "",
    llmBefore: "Một ngày mấy viên và uống trước hay sau ăn?",
    addWord: "",
    llmAfter: "",
    note: "",
  },
  {
    id: "rev_15",
    title: "#15 · SPK_1 · Bệnh nhân · 2:03–2:08 · Thiếu từ đệm",
    priority: "red",
    asrBefore: "dạ em uống hai viên ",
    delWord: "sáng tối",
    asrAfter: "",
    llmBefore: "Dạ ",
    addWord: "à sáng với tối",
    llmAfter: " mỗi lần hai viên.",
    note: "Nghe lại 2:04 có từ đệm 'à'",
  },
];

const QUICK_REASONS = [
  "Thiếu từ đệm",
  "Sai tên thuốc / thuật ngữ",
  "Cắt biên thiếu âm",
  "Sai dấu thanh",
];

export default function ReviewPage() {
  const { notify } = useRolePreview();
  const [items, setItems] = useState<ReviewItem[]>(INITIAL_ITEMS);
  const [index, setIndex] = useState(0);
  const [compareMode, setCompareMode] = useState<"asr" | "llm">("asr");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  const current = items[index] ?? items[0];

  const stats = useMemo(() => {
    const decided = items.filter((i) => i.decision).length;
    const rejected = items.filter((i) => i.decision === "reject").length;
    const rejectRate = decided > 0 ? Math.round((rejected / decided) * 100) : 0;
    return { total: items.length, decided, rejected, rejectRate };
  }, [items]);

  const advance = useCallback((nextIdx: number) => {
    if (nextIdx >= 0 && nextIdx < items.length) {
      setIndex(nextIdx);
      setReason(items[nextIdx].reason ?? "");
      setError("");
    }
  }, [items]);

  const handleApprove = useCallback(() => {
    setError("");
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, decision: "approve", reason: "" } : item)),
    );
    notify("success", `Đã Approve ${current.title.split(" · ")[0]}`);
    if (index < items.length - 1) advance(index + 1);
  }, [index, current.title, items.length, notify, advance]);

  const handleReject = useCallback(() => {
    if (!reason.trim()) {
      setError("Bắt buộc nhập (hoặc chọn nhanh) lý do khi Reject để gửi lại cho Annotator.");
      return;
    }
    setError("");
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, decision: "reject", reason: reason.trim() } : item)),
    );
    notify("warning", `Đã Reject ${current.title.split(" · ")[0]} kèm lý do`);
    if (index < items.length - 1) advance(index + 1);
  }, [reason, index, current.title, items.length, notify, advance]);

  // Real A / R shortcuts when focus is not inside text inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if (inField || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleApprove();
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        handleReject();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleApprove, handleReject]);

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Duyệt chéo · <span className="mono">aud_0042.wav</span>
          </h1>
          <Typography.Text type="secondary">
            Người sửa: <span className="mono">reviewer_17</span> · Người duyệt:{" "}
            <span className="mono">reviewer_09</span> (hệ thống chặn tự duyệt)
          </Typography.Text>
        </div>

        <Space wrap size={10}>
          <Progress
            percent={Math.round((stats.decided / stats.total) * 100)}
            size="small"
            style={{ width: 110, margin: 0 }}
            strokeColor="#0891B2"
            showInfo={false}
          />
          <Tag color="processing">Đã duyệt {stats.decided}/{stats.total}</Tag>
          <Tag color={stats.rejectRate > 20 ? "error" : "default"}>
            Tỉ lệ Reject: {stats.rejectRate}%
          </Tag>
        </Space>
      </div>

      {stats.rejectRate > 20 && (
        <Alert
          type="error"
          showIcon
          message="Tỉ lệ Reject đã vượt ngưỡng 20% — theo quy tắc v3, cả file aud_0042.wav sẽ tự động chuyển sang duyệt 100%."
        />
      )}

      <Card
        size="small"
        title={
          <Space wrap size={8}>
            <span className={`priority-dot priority-dot--${current.priority}`} aria-hidden="true" />
            <span>{current.title}</span>
            {current.decision && (
              <Tag color={current.decision === "approve" ? "success" : "error"}>
                {current.decision === "approve" ? "Đã Approve" : "Đã Reject"}
              </Tag>
            )}
          </Space>
        }
        extra={
          <Space size={8}>
            <Segmented
              size="small"
              value={compareMode}
              onChange={(v) => setCompareMode(v as "asr" | "llm")}
              options={[
                { label: "So với ASR", value: "asr" },
                { label: "So với LLM", value: "llm" },
              ]}
            />
            <Button size="small" icon={<LeftOutlined />} disabled={index === 0} onClick={() => advance(index - 1)} aria-label="Đoạn trước" />
            <Button size="small" icon={<RightOutlined />} disabled={index >= items.length - 1} onClick={() => advance(index + 1)} aria-label="Đoạn sau" />
          </Space>
        }
        style={{ borderColor: "var(--color-border)" }}
      >
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          {compareMode === "asr" ? (
            <>
              <div style={{ padding: "10px 14px", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-border)", background: "#F8FAFC" }}>
                <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 4 }}>ASR cũ (dạng đọc)</div>
                <div style={{ fontSize: 15 }}>
                  {current.asrBefore}
                  {current.delWord && <span className="diff-del">{current.delWord}</span>}
                  {current.asrAfter}
                </div>
              </div>
              <div style={{ padding: "10px 14px", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-border)", background: "#FFFFFF" }}>
                <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 4 }}>Bản người sửa</div>
                <div style={{ fontSize: 15 }}>
                  {current.asrBefore}
                  {current.addWord && <span className="diff-add">{current.addWord}</span>}
                  {current.asrAfter}
                </div>
              </div>
            </>
          ) : (
            <div style={{ padding: "10px 14px", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-border)", background: "#FFFFFF" }}>
              <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 4 }}>Đối chiếu với gợi ý LLM</div>
              <div style={{ fontSize: 15 }}>
                {current.llmBefore}
                {current.addWord && <span className="diff-add">{current.addWord}</span>}
                {current.llmAfter}
              </div>
            </div>
          )}

          {current.note && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Ghi chú từ Annotator: <em>{current.note}</em>
            </Typography.Text>
          )}

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              Chọn nhanh lý do nếu Reject:
            </div>
            <Space wrap size={6} style={{ marginBottom: 8 }}>
              {QUICK_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="chip-btn chip-btn--danger"
                  aria-pressed={reason === r}
                  onClick={() => {
                    setReason(r);
                    setError("");
                  }}
                >
                  {r}
                </button>
              ))}
            </Space>
            <label htmlFor="reject-reason" className="visually-hidden">
              Lý do nếu Reject
            </label>
            <Input
              id="reject-reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError("");
              }}
              placeholder="Hoặc gõ lý do cụ thể (bắt buộc khi Reject)..."
            />
          </div>

          {error && <Alert type="error" showIcon message={error} />}

          <Space wrap size={10}>
            <Button
              type="primary"
              size="large"
              icon={<CheckOutlined />}
              onClick={handleApprove}
              style={{ background: "#16A34A", borderColor: "#16A34A" }}
            >
              Approve <kbd className="kbd-key" style={{ marginLeft: 4 }}>A</kbd>
            </Button>
            <Button danger size="large" icon={<CloseOutlined />} onClick={handleReject}>
              Reject <kbd className="kbd-key" style={{ marginLeft: 4 }}>R</kbd>
            </Button>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Nhấn A / R trên bàn phím khi không đặt con trỏ trong ô nhập lý do.
            </Typography.Text>
          </Space>
        </Space>
      </Card>
    </Space>
  );
}
