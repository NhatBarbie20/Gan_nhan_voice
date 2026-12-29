import { LockOutlined, TeamOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Button, Popconfirm, Space, Table, Tag, Tooltip, Typography } from "antd";
import { useMemo, useState, type Key } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";

type ReviewerAssignmentBrief = components["schemas"]["ReviewerAssignmentBrief"];
type ReviewDispatchSegmentRow = components["schemas"]["ReviewDispatchSegmentRow"];

const PRIORITY_META: Record<string, { label: string; dotClass: string }> = {
  red: { label: "Đỏ", dotClass: "priority-dot--red" },
  yellow: { label: "Vàng", dotClass: "priority-dot--yellow" },
  green: { label: "Xanh", dotClass: "priority-dot--green" },
};

const STATUS_META: Record<string, { label: string; color: string }> = {
  in_review: { label: "Chờ duyệt", color: "processing" },
  accepted: { label: "Đã chấp nhận", color: "cyan" },
  approved: { label: "Đã duyệt", color: "success" },
  editing: { label: "Đang sửa", color: "default" },
  todo: { label: "Chưa làm", color: "default" },
  pending: { label: "Chờ xử lý", color: "default" },
  discarded: { label: "Loại bỏ", color: "default" },
};

function formatMs(ms: number): string {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

export interface ReviewAllocationBarProps {
  totalSegments: number;
  allocations: ReviewerAssignmentBrief[];
  unassignedInReviewCount: number;
  onInspect?: () => void;
}

/**
 * Horizontal stacked bar showing how review segments inside a file are distributed
 * across Reviewers (mirroring SegmentAllocationBar.tsx).
 */
export function ReviewAllocationBar({
  totalSegments,
  allocations,
  unassignedInReviewCount,
  onInspect,
}: ReviewAllocationBarProps) {
  const denom = Math.max(
    1,
    allocations.reduce((sum, rv) => sum + (rv.segment_count ?? 0), 0) +
      unassignedInReviewCount,
  );

  if (allocations.length === 0 && unassignedInReviewCount === 0) {
    return (
      <div
        className={onInspect ? "seg-alloc seg-alloc--interactive" : "seg-alloc"}
        onClick={onInspect}
        role={onInspect ? "button" : undefined}
        tabIndex={onInspect ? 0 : undefined}
        aria-label={onInspect ? "Chưa giao đoạn duyệt nào. Bấm để chọn đoạn." : undefined}
        onKeyDown={
          onInspect
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onInspect();
                }
              }
            : undefined
        }
      >
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Chưa phân công Reviewer ({totalSegments} đoạn)
        </Typography.Text>
      </div>
    );
  }

  const barAria = [
    ...allocations.map(
      (rv) => `${shortDisplayName(rv.reviewer_name, rv.reviewer_email)} ${rv.segment_count} đoạn`,
    ),
    ...(unassignedInReviewCount > 0 ? [`chưa có Reviewer ${unassignedInReviewCount} đoạn`] : []),
  ].join(", ");

  return (
    <div
      className={onInspect ? "seg-alloc seg-alloc--interactive" : "seg-alloc"}
      onClick={onInspect}
      role={onInspect ? "button" : undefined}
      tabIndex={onInspect ? 0 : undefined}
      aria-label={onInspect ? `Phân bổ duyệt: ${barAria}. Bấm để mở danh sách đoạn.` : undefined}
      onKeyDown={
        onInspect
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onInspect();
              }
            }
          : undefined
      }
    >
      <div className="seg-bar" role="img" aria-label={barAria}>
        {allocations.map((rv) => {
          const palette = getAnnotatorColor(rv.reviewer_id);
          const pct = Math.max(0, ((rv.segment_count ?? 0) / denom) * 100);
          const rangeText = (rv.segment_ranges ?? []).join(", ");
          const ir = rv.in_review_count ?? 0;
          const ap = rv.approved_count ?? 0;
          return (
            <Tooltip
              key={rv.reviewer_id}
              title={`${rv.reviewer_name}${rangeText ? ` · ${rangeText}` : ""} · ${rv.segment_count} đoạn (chờ ${ir}, đã duyệt ${ap})`}
            >
              <span
                className="seg-bar-piece"
                style={{ width: `${pct}%`, background: palette.bar }}
              />
            </Tooltip>
          );
        })}
        {unassignedInReviewCount > 0 && (
          <Tooltip title={`Chờ duyệt chưa có Reviewer: ${unassignedInReviewCount} đoạn`}>
            <span
              className="seg-bar-piece seg-bar-piece--empty"
              style={{ width: `${(unassignedInReviewCount / denom) * 100}%` }}
            />
          </Tooltip>
        )}
      </div>

      <div className="seg-legend">
        {allocations.map((rv) => {
          const palette = getAnnotatorColor(rv.reviewer_id);
          const short = shortDisplayName(rv.reviewer_name, rv.reviewer_email);
          const ranges = rv.segment_ranges ?? [];
          const rangeBadge =
            ranges.length === 0
              ? ""
              : ranges.length <= 2
                ? ranges.join(", ")
                : `${ranges[0]} +${ranges.length - 1}`;
          const ir = rv.in_review_count ?? 0;
          const ap = rv.approved_count ?? 0;
          return (
            <Tooltip
              key={rv.reviewer_id}
              title={`${rv.reviewer_name} (${rv.reviewer_email}) · ${ranges.join(", ")} · Tổng ${rv.segment_count} đoạn (chờ ${ir}, duyệt ${ap})`}
            >
              <span
                className="seg-legend-chip"
                style={{
                  background: palette.bg,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              >
                <span
                  className="annotator-dot"
                  style={{ background: palette.dot }}
                  aria-hidden="true"
                />
                <span>{short}</span>
                {rangeBadge && <span className="mono">{rangeBadge}</span>}
                <span className="mono" style={{ opacity: 0.85 }}>
                  ({ap}/{rv.segment_count})
                </span>
              </span>
            </Tooltip>
          );
        })}
        {unassignedInReviewCount > 0 && (
          <span className="seg-legend-chip seg-legend-chip--unassigned">
            <span>Chưa giao</span>
            <span className="mono">{unassignedInReviewCount}</span>
          </span>
        )}
      </div>
    </div>
  );
}

export interface ReviewFileSegmentsExpandPanelProps {
  projectId: string;
  audioId: string;
  selectedReviewerIds: string[];
  selectedReviewerSummary: string;
  dispatching: boolean;
  onDispatchSegments: (segmentIds: string[], reviewerIds: string[]) => void;
}

/** Expandable segment picker inside the Review Coordinator file table. */
export function ReviewFileSegmentsExpandPanel({
  projectId,
  audioId,
  selectedReviewerIds,
  selectedReviewerSummary,
  dispatching,
  onDispatchSegments,
}: ReviewFileSegmentsExpandPanelProps) {
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);

  const segmentsQuery = useQuery<ReviewDispatchSegmentRow[]>({
    queryKey: ["review-audio-segments", projectId, audioId],
    queryFn: () =>
      apiFetch<ReviewDispatchSegmentRow[]>(
        `/projects/${projectId}/reviews/audio/${audioId}/segments`,
      ),
    retry: 1,
  });

  const rows = segmentsQuery.data ?? [];
  const counts = useMemo(() => {
    const inReview = rows.filter((r) => r.status === "in_review").length;
    const ready = rows.filter((r) => r.review_eligible && r.status !== "in_review").length;
    const approved = rows.filter((r) => r.status === "approved").length;
    return { total: rows.length, inReview, ready, approved };
  }, [rows]);

  const selectedIds = selectedKeys.map(String);
  const hasSelectedAssigned = useMemo(() => {
    const set = new Set(selectedIds);
    return rows.some(
      (r) => set.has(r.segment_id) && r.status === "in_review" && Boolean(r.reviewer_id),
    );
  }, [rows, selectedIds]);

  return (
    <div className="seg-expand-panel">
      <div className="seg-expand-toolbar">
        <Space wrap size={6}>
          <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
            {counts.total} đoạn
          </span>
          <Tag color="processing" style={{ marginInlineEnd: 0 }}>
            Chờ duyệt: {counts.inReview}
          </Tag>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
            Sẵn sàng: {counts.ready}
          </Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>
            Đã duyệt: {counts.approved}
          </Tag>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() =>
              setSelectedKeys(
                rows
                  .filter(
                    (r) => r.review_eligible && r.status === "in_review" && !r.reviewer_id,
                  )
                  .map((r) => r.segment_id),
              )
            }
          >
            Chưa có Reviewer
          </Button>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() =>
              setSelectedKeys(
                rows
                  .filter((r) => r.review_eligible && r.status === "in_review")
                  .map((r) => r.segment_id),
              )
            }
          >
            Đang chờ duyệt
          </Button>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() =>
              setSelectedKeys(rows.filter((r) => r.review_eligible).map((r) => r.segment_id))
            }
          >
            Tất cả sẵn sàng
          </Button>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() =>
              setSelectedKeys(
                rows
                  .filter((r) => r.review_eligible && r.priority === "red")
                  .map((r) => r.segment_id),
              )
            }
          >
            Ưu tiên Đỏ
          </Button>
          {selectedIds.length > 0 && (
            <Button
              size="small"
              type="link"
              style={{ paddingInline: 4 }}
              onClick={() => setSelectedKeys([])}
            >
              Bỏ chọn ({selectedIds.length})
            </Button>
          )}
        </Space>

        <Space wrap size={6}>
          {selectedIds.length > 0 && selectedReviewerIds.length === 0 && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Chọn Reviewer ở thanh xanh phía trên để giao {selectedIds.length} đoạn.
            </Typography.Text>
          )}
          <Button
            size="small"
            type="primary"
            icon={<TeamOutlined />}
            disabled={selectedIds.length === 0 || selectedReviewerIds.length === 0}
            loading={dispatching}
            onClick={() => {
              onDispatchSegments(selectedIds, selectedReviewerIds);
              setSelectedKeys([]);
            }}
          >
            {selectedReviewerIds.length <= 1
              ? `Giao ${selectedIds.length} đoạn${selectedReviewerSummary ? ` → ${selectedReviewerSummary}` : ""}`
              : `Chia đều ${selectedIds.length} đoạn (${selectedReviewerIds.length} Reviewer)`}
          </Button>
          {hasSelectedAssigned && (
            <Popconfirm
              title={`Gỡ Reviewer khỏi ${selectedIds.length} đoạn chờ duyệt đã chọn?`}
              okText="Gỡ"
              cancelText="Hủy"
              onConfirm={() => {
                onDispatchSegments(selectedIds, []);
                setSelectedKeys([]);
              }}
            >
              <Button size="small" loading={dispatching}>
                Gỡ phân công ({selectedIds.length})
              </Button>
            </Popconfirm>
          )}
        </Space>
      </div>

      {segmentsQuery.isLoading && rows.length === 0 ? (
        <div role="status" aria-busy="true" aria-label="Đang tải danh sách đoạn...">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="sk-table-row">
              <div className="sk-block" style={{ width: 42, height: 18 }} />
              <div className="sk-block" style={{ width: 130, height: 18 }} />
              <div className="sk-block" style={{ width: "42%", height: 18 }} />
              <div className="sk-block" style={{ width: 88, height: 22, borderRadius: 999 }} />
            </div>
          ))}
        </div>
      ) : (
        <Table
          size="small"
          loading={segmentsQuery.isFetching}
          rowKey="segment_id"
          dataSource={rows}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: setSelectedKeys,
            getCheckboxProps: (record) => ({
              disabled: !record.review_eligible,
              title: !record.review_eligible
                ? (record.ineligible_reason ?? "Đoạn chưa đủ điều kiện duyệt")
                : undefined,
            }),
          }}
          columns={[
            {
              title: "Đoạn",
              key: "seg_index",
              width: 68,
              render: (_, row) => (
                <span className="mono" style={{ fontWeight: 600 }}>
                  #{row.seg_index}
                </span>
              ),
            },
            {
              title: "Mốc thời gian",
              key: "range",
              width: 150,
              render: (_, row) => {
                const durS = Math.max(0, (row.end_ms - row.start_ms) / 1000).toFixed(1);
                return (
                  <span className="mono" style={{ fontSize: 12 }}>
                    {formatMs(row.start_ms)}–{formatMs(row.end_ms)}{" "}
                    <span style={{ color: "var(--color-text-muted)" }}>({durS}s)</span>
                  </span>
                );
              },
            },
            {
              title: "Ưu tiên",
              dataIndex: "priority",
              key: "priority",
              width: 82,
              render: (p: string) => {
                const meta = PRIORITY_META[p] ?? { label: p, dotClass: "priority-dot--yellow" };
                return (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
                    <span className={`priority-dot ${meta.dotClass}`} aria-hidden="true" />
                    <span>{meta.label}</span>
                  </span>
                );
              },
            },
            {
              title: "Nội dung",
              key: "text",
              render: (_, row) => {
                const txt = row.current_text || row.asr_text;
                return txt ? (
                  <Typography.Text ellipsis={{ tooltip: txt }} style={{ maxWidth: 300, fontSize: 12.5 }}>
                    {txt}
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    (Trống)
                  </Typography.Text>
                );
              },
            },
            {
              title: "Annotator",
              key: "editor",
              width: 130,
              render: (_, row) =>
                row.editor_id ? (
                  <Tooltip title={`${row.editor_name} (${row.editor_email ?? ""})`}>
                    <Typography.Text style={{ fontSize: 12 }}>
                      {shortDisplayName(row.editor_name ?? "", row.editor_email ?? "")}
                    </Typography.Text>
                  </Tooltip>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    —
                  </Typography.Text>
                ),
            },
            {
              title: "Trạng thái",
              key: "status",
              width: 125,
              render: (_, row) => {
                if (row.needs_rework) {
                  return (
                    <Tag color="error" style={{ marginInlineEnd: 0 }}>
                      Bị trả lại
                    </Tag>
                  );
                }
                const meta = STATUS_META[row.status] ?? { label: row.status, color: "default" };
                return (
                  <Tooltip title={row.ineligible_reason ?? undefined}>
                    <Tag
                      color={meta.color}
                      icon={row.status === "approved" ? <LockOutlined /> : undefined}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {meta.label}
                    </Tag>
                  </Tooltip>
                );
              },
            },
            {
              title: "Reviewer",
              key: "reviewer",
              width: 145,
              render: (_, row) => {
                if (!row.reviewer_id) {
                  return (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {row.status === "in_review" ? "Chưa giao" : "—"}
                    </Typography.Text>
                  );
                }
                const palette = getAnnotatorColor(row.reviewer_id);
                return (
                  <Tooltip title={`${row.reviewer_name} (${row.reviewer_email ?? ""})`}>
                    <span
                      className="seg-legend-chip"
                      style={{
                        background: palette.bg,
                        borderColor: palette.border,
                        color: palette.text,
                      }}
                    >
                      <span
                        className="annotator-dot"
                        style={{ background: palette.dot }}
                        aria-hidden="true"
                      />
                      <span>
                        {shortDisplayName(row.reviewer_name ?? "", row.reviewer_email ?? "")}
                      </span>
                    </span>
                  </Tooltip>
                );
              },
            },
          ]}
        />
      )}
    </div>
  );
}
