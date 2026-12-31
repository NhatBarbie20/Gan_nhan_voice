import { Segmented, Space, Tag, Typography } from "antd";
import { useMemo, useState } from "react";

import { diffTranscriptWords, normalizeCompareWord } from "../utils/wordDiff";

type CompareMode = "asr" | "spoken" | "llm";

export interface ReviewDiffPanelProps {
  asrText?: string | null;
  llmText?: string | null;
  asrSpoken?: string | null;
  annotatorText?: string | null;
  annotatorSpoken?: string | null;
  annotatorLabel?: string | null;
  reviewerText?: string | null;
}

function toSpokenPreview(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map(normalizeCompareWord)
    .filter(Boolean)
    .join(" ");
}

/**
 * Three-line word-level diff panel always showing:
 * 1. Reference baseline (ASR / ASR spoken / LLM)
 * 2. Annotator transcript (never replaced by Reviewer edits)
 * 3. Reviewer quick-fix transcript (diffed against Annotator)
 */
export function ReviewDiffPanel({
  asrText,
  llmText,
  asrSpoken,
  annotatorText,
  annotatorSpoken,
  annotatorLabel,
  reviewerText,
}: ReviewDiffPanelProps) {
  const [mode, setMode] = useState<CompareMode>("asr");
  const hasLlm = Boolean(llmText && llmText.trim());
  const effectiveMode: CompareMode = mode === "llm" && !hasLlm ? "asr" : mode;

  const baseLabel =
    effectiveMode === "llm"
      ? "Bản LLM"
      : effectiveMode === "spoken"
        ? "ASR (dạng đọc)"
        : "Gốc ASR";

  const baseText = (
    effectiveMode === "llm"
      ? (llmText ?? "")
      : effectiveMode === "spoken"
        ? (asrSpoken ?? asrText ?? "")
        : (asrText ?? "")
  ).toLocaleLowerCase("vi");

  const annotatorRaw = (annotatorText ?? "").toLocaleLowerCase("vi");
  const annotatorTarget =
    effectiveMode === "spoken"
      ? (annotatorSpoken ?? toSpokenPreview(annotatorRaw)).toLocaleLowerCase("vi")
      : annotatorRaw;

  const reviewerRaw = (
    reviewerText !== null && reviewerText !== undefined ? reviewerText : annotatorRaw
  ).toLocaleLowerCase("vi");
  const reviewerTarget =
    effectiveMode === "spoken" ? toSpokenPreview(reviewerRaw) : reviewerRaw;

  const annDiff = useMemo(
    () => diffTranscriptWords(baseText, annotatorTarget),
    [baseText, annotatorTarget],
  );
  const revDiff = useMemo(
    () => diffTranscriptWords(annotatorTarget, reviewerTarget),
    [annotatorTarget, reviewerTarget],
  );
  const reviewerHasExactChange = reviewerRaw.trim() !== annotatorRaw.trim();
  const reviewerEdited = revDiff.hasChanges || reviewerHasExactChange;

  return (
    <div className="review-diff-box">
      <div className="review-diff-header">
        <Segmented<CompareMode>
          size="small"
          value={effectiveMode}
          onChange={setMode}
          options={[
            { label: "So với ASR gốc", value: "asr" },
            { label: "Dạng đọc", value: "spoken" },
            ...(hasLlm ? [{ label: "So với LLM", value: "llm" as const }] : []),
          ]}
        />
        <Space size={6} wrap>
          {!annDiff.hasChanges ? (
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              Khớp {effectiveMode === "llm" ? "bản LLM" : "gốc ASR"}
            </Tag>
          ) : (
            <>
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                -{annDiff.deleted} xóa
              </Tag>
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                ~{annDiff.replaced} sửa
              </Tag>
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                +{annDiff.added} thêm
              </Tag>
              <span className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                WER {annDiff.werPct}%
              </span>
            </>
          )}
          {reviewerEdited && (
            <Tag color="processing" style={{ marginInlineEnd: 0 }}>
              Người duyệt sửa
              {revDiff.hasChanges
                ? ` (-${revDiff.deleted} ~${revDiff.replaced} +${revDiff.added})`
                : " (dấu/chữ hoa)"}
            </Tag>
          )}
        </Space>
      </div>

      {/* Row 1: Reference baseline (ASR / spoken / LLM) */}
      <div className="review-diff-row">
        <span className="review-diff-label">{baseLabel}</span>
        <div className="review-diff-text">
          {annDiff.tokens.length === 0 ? (
            <Typography.Text type="secondary">(Trống)</Typography.Text>
          ) : (
            annDiff.tokens.map((tok, i) => {
              if (tok.op === "equal") {
                return <span key={i}>{tok.original} </span>;
              }
              if (tok.op === "delete") {
                return (
                  <span key={i} className="diff-del" style={{ marginRight: 4 }}>
                    {tok.original}
                  </span>
                );
              }
              if (tok.op === "replace") {
                return (
                  <span key={i} className="diff-sub" style={{ marginRight: 4 }}>
                    {tok.original}
                  </span>
                );
              }
              return null;
            })
          )}
        </div>
      </div>

      {/* Row 2: Annotator output (never replaced by reviewer edits) */}
      <div className="review-diff-row review-diff-row--target">
        <div className="review-diff-label">
          <div>Annotator</div>
          {annotatorLabel && (
            <div style={{ fontSize: 11, fontWeight: 500, opacity: 0.78 }}>{annotatorLabel}</div>
          )}
        </div>
        <div className="review-diff-text">
          {annDiff.tokens.length === 0 ? (
            <Typography.Text type="secondary">(Trống)</Typography.Text>
          ) : (
            annDiff.tokens.map((tok, i) => {
              if (tok.op === "equal") {
                return <span key={i}>{tok.edited} </span>;
              }
              if (tok.op === "insert") {
                return (
                  <span key={i} className="diff-add" style={{ marginRight: 4 }}>
                    {tok.edited}
                  </span>
                );
              }
              if (tok.op === "replace") {
                return (
                  <span key={i} className="diff-sub" style={{ marginRight: 4 }}>
                    {tok.edited}
                  </span>
                );
              }
              return null;
            })
          )}
        </div>
      </div>

      {/* Row 3: Reviewer quick-fix output (diffed against Annotator) */}
      <div className="review-diff-row review-diff-row--reviewer">
        <span className="review-diff-label">Người duyệt</span>
        <div className="review-diff-text">
          {revDiff.tokens.length === 0 ? (
            <Typography.Text type="secondary">(Trống)</Typography.Text>
          ) : (
            <>
              {revDiff.tokens.map((tok, i) => {
                if (tok.op === "equal") {
                  return <span key={i}>{tok.edited} </span>;
                }
                if (tok.op === "insert") {
                  return (
                    <span key={i} className="diff-add" style={{ marginRight: 4 }}>
                      {tok.edited}
                    </span>
                  );
                }
                if (tok.op === "replace") {
                  return (
                    <span key={i} className="diff-sub" style={{ marginRight: 4 }}>
                      {tok.edited}
                    </span>
                  );
                }
                if (tok.op === "delete") {
                  return (
                    <span key={i} className="diff-del" style={{ marginRight: 4 }}>
                      {tok.original}
                    </span>
                  );
                }
                return null;
              })}
              {!reviewerEdited && (
                <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 4 }}>
                  (giữ nguyên bản Annotator)
                </Typography.Text>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
