import { AudioOutlined, LockOutlined, TeamOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Button, Popconfirm, Space, Table, Tag, Tooltip, Typography } from "antd";
import { useMemo, useState, type Key } from "react";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";

type AudioAssignmentSummary = components["schemas"]["AudioAssignmentSummary"];
type SegmentItem = components["schemas"]["Segment"];

const PRIORITY_META: Record<string, { label: string; dotClass: string }> = {
  red: { label: "Đỏ", dotClass: "priority-dot--red" },
  yellow: { label: "Vàng", dotClass: "priority-dot--yellow" },
  green: { label: "Xanh", dotClass: "priority-dot--green" },
};

function formatMs(ms: number): string {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

export interface SegmentAllocationBarProps {
  totalSegments: number;
  assignments: AudioAssignmentSummary[];
  unassignedCount: number;
  onInspect?: () => void;
}

/**
 * Horizontal stacked segment-allocation bar showing how cut VAD segments inside a file
 * are distributed across annotators (with ranges like #1–#16, never "whole file").
 */
export function SegmentAllocationBar({
  totalSegments,
  assignments,
  unassignedCount,
  onInspect,
}: SegmentAllocationBarProps) {
  if (totalSegments === 0) {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Chưa cắt đoạn VAD
      </Typography.Text>
    );
  }

  const orderedAssignments = [...assignments].sort(
    (a, b) => (a.segment_indices?.[0] ?? 999999) - (b.segment_indices?.[0] ?? 999999),
  );

  const barAria = orderedAssignments.length
    ? `Phân bổ ${totalSegments} đoạn: ${orderedAssignments
        .map((a) => `${shortDisplayName(a.assignee_name, a.assignee_email)} ${a.segment_count} đoạn`)
        .join(", ")}${unassignedCount > 0 ? `, chưa giao ${unassignedCount} đoạn` : ""}`
    : `Chưa giao cả ${totalSegments} đoạn`;

  return (
    <div
      className={onInspect ? "seg-alloc seg-alloc--interactive" : "seg-alloc"}
      onClick={onInspect}
      role={onInspect ? "button" : undefined}
      tabIndex={onInspect ? 0 : undefined}
      aria-label={onInspect ? `${barAria}. Bấm để mở danh sách đoạn.` : undefined}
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
        {orderedAssignments.map((a) => {
          const palette = getAnnotatorColor(a.assignee_id);
          const pct = Math.max(0, (a.segment_count / totalSegments) * 100);
          const rangeText =
            a.segment_ranges && a.segment_ranges.length > 0
              ? a.segment_ranges.join(", ")
              : `#1–#${totalSegments}`;
          return (
            <Tooltip
              key={a.task_id}
              title={`${a.assignee_name} · ${rangeText} · ${a.segment_count} đoạn (đã làm ${a.done_segment_count ?? 0}, còn ${a.remaining_segment_count ?? a.segment_count})`}
            >
              <span
                className="seg-bar-piece"
                style={{ width: `${pct}%`, background: palette.bar }}
              />
            </Tooltip>
          );
        })}
        {unassignedCount > 0 && (
          <Tooltip title={`Chưa giao: ${unassignedCount} / ${totalSegments} đoạn`}>
            <span
              className="seg-bar-piece seg-bar-piece--empty"
              style={{ width: `${(unassignedCount / totalSegments) * 100}%` }}
            />
          </Tooltip>
        )}
      </div>

      <div className="seg-legend">
        {orderedAssignments.map((a) => {
          const palette = getAnnotatorColor(a.assignee_id);
          const short = shortDisplayName(a.assignee_name, a.assignee_email);
          const ranges = a.segment_ranges ?? [];
          const rangeBadge =
            ranges.length === 0
              ? `#1–#${totalSegments}`
              : ranges.length <= 2
                ? ranges.join(", ")
                : `${ranges[0]} +${ranges.length - 1}`;
          const doneCnt = a.done_segment_count ?? 0;
          const remCnt = a.remaining_segment_count ?? a.segment_count;
          const fullTip = `${a.assignee_name} (${a.assignee_email}) · ${ranges.join(", ")} · Tổng ${a.segment_count}đ (xong ${doneCnt}, còn ${remCnt})`;
          return (
            <Tooltip key={a.task_id} title={fullTip}>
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
                <span className="mono">{rangeBadge}</span>
                <span className="mono" style={{ opacity: 0.85 }}>
                  ({a.segment_count}đ)
                </span>
              </span>
            </Tooltip>
          );
        })}
        {unassignedCount > 0 && (
          <span className="seg-legend-chip seg-legend-chip--unassigned">
            <span>Chưa giao</span>
            <span className="mono">{unassignedCount}đ</span>
          </span>
        )}
      </div>
    </div>
  );
}

export interface FileSegmentsExpandPanelProps {
  audioId: string;
  selectedAssigneeIds: string[];
  selectedAssigneeSummary: string;
  assigning: boolean;
  onAssignSegments: (segmentIds: string[], assigneeIds: string[]) => void;
}

/** Expanded row panel inside Files table allowing segment-by-segment inspection & assignment. */
export function FileSegmentsExpandPanel({
  audioId,
  selectedAssigneeIds,
  selectedAssigneeSummary,
  assigning,
  onAssignSegments,
}: FileSegmentsExpandPanelProps) {
  const navigate = useNavigate();
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);

  const segmentsQuery = useQuery<SegmentItem[]>({
    queryKey: ["audio-segments", audioId],
    queryFn: () => apiFetch<SegmentItem[]>(`/audio/${audioId}/segments`),
    retry: 1,
  });

  const rows = segmentsQuery.data ?? [];
  const counts = useMemo(() => {
    const done = rows.filter((r) => r.is_done).length;
    const unassigned = rows.filter((r) => !r.is_done && !r.assignee_id).length;
    const assignedTodo = rows.length - done - unassigned;
    return { total: rows.length, done, unassigned, assignedTodo };
  }, [rows]);

  const selectedIds = selectedKeys.map(String);
  const hasSelectedAssigned = useMemo(() => {
    const set = new Set(selectedIds);
    return rows.some((r) => set.has(r.id) && Boolean(r.assignee_id) && !r.is_done);
  }, [rows, selectedIds]);

  return (
    <div className="seg-expand-panel">
      <div className="seg-expand-toolbar">
        <Space wrap size={8}>
          <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
            {counts.total} đoạn
          </span>
          <Tag style={{ marginInlineEnd: 0 }}>Chưa giao: {counts.unassigned}</Tag>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
            Đang làm: {counts.assignedTodo}
          </Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>
            Đã xong: {counts.done}
          </Tag>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() =>
              setSelectedKeys(rows.filter((r) => !r.is_done && !r.assignee_id).map((r) => r.id))
            }
          >
            Chọn chưa giao
          </Button>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() => setSelectedKeys(rows.filter((r) => !r.is_done).map((r) => r.id))}
          >
            Chọn chưa làm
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
          {selectedIds.length > 0 && selectedAssigneeIds.length === 0 && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Chọn Annotator ở thanh xanh phía trên để giao {selectedIds.length} đoạn.
            </Typography.Text>
          )}
          <Button
            size="small"
            type="primary"
            icon={<TeamOutlined />}
            disabled={selectedIds.length === 0 || selectedAssigneeIds.length === 0}
            loading={assigning}
            onClick={() => {
              onAssignSegments(selectedIds, selectedAssigneeIds);
              setSelectedKeys([]);
            }}
          >
            {selectedAssigneeIds.length <= 1
              ? `Giao ${selectedIds.length} đoạn${selectedAssigneeSummary ? ` → ${selectedAssigneeSummary}` : ""}`
              : `Chia đều ${selectedIds.length} đoạn (${selectedAssigneeIds.length} người)`}
          </Button>
          {hasSelectedAssigned && (
            <Popconfirm
              title={`Gỡ phân công ${selectedIds.length} đoạn chưa làm đã chọn?`}
              okText="Gỡ"
              cancelText="Hủy"
              onConfirm={() => {
                onAssignSegments(selectedIds, []);
                setSelectedKeys([]);
              }}
            >
              <Button size="small" loading={assigning}>
                Gỡ việc ({selectedIds.length})
              </Button>
            </Popconfirm>
          )}
        </Space>
      </div>

      {segmentsQuery.isLoading && rows.length === 0 ? (
        <div role="status" aria-busy="true" aria-label="Đang tải danh sách đoạn cắt...">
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
          rowKey="id"
          dataSource={rows}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: setSelectedKeys,
            getCheckboxProps: (record) => ({
              disabled: Boolean(record.is_done),
              title: record.is_done ? "Đoạn đã làm — được bảo vệ" : undefined,
            }),
          }}
          columns={[
          {
            title: "Đoạn",
            key: "seg_index",
            width: 68,
            render: (_, row, idx) => (
              <span className="mono" style={{ fontWeight: 600 }}>
                #{row.seg_index || idx + 1}
              </span>
            ),
          },
          {
            title: "Mốc thời gian",
            key: "range",
            width: 155,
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
            title: "Transcript ASR",
            dataIndex: "asr_text",
            key: "asr_text",
            render: (val?: string | null) =>
              val ? (
                <Typography.Text
                  ellipsis={{ tooltip: val.toLocaleLowerCase("vi") }}
                  style={{ maxWidth: 340, fontSize: 12.5 }}
                >
                  {val.toLocaleLowerCase("vi")}
                </Typography.Text>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  (Chưa có ASR)
                </Typography.Text>
              ),
          },
          {
            title: "Trạng thái",
            key: "is_done",
            width: 96,
            render: (_, row) =>
              row.is_done ? (
                <Tag color="success" icon={<LockOutlined />} style={{ marginInlineEnd: 0 }}>
                  Đã làm
                </Tag>
              ) : (
                <Tag style={{ marginInlineEnd: 0 }}>Chưa làm</Tag>
              ),
          },
          {
            title: "Người phụ trách",
            key: "assignee",
            width: 155,
            render: (_, row) => {
              if (!row.assignee_id) {
                return (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Chưa giao
                  </Typography.Text>
                );
              }
              const palette = getAnnotatorColor(row.assignee_id);
              return (
                <Tooltip title={`${row.assignee_name} (${row.assignee_email ?? ""})`}>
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
                    <span>{shortDisplayName(row.assignee_name, row.assignee_email)}</span>
                  </span>
                </Tooltip>
              );
            },
          },
          {
            title: "",
            key: "open",
            width: 72,
            align: "right",
            render: (_, row) => (
              <Button
                size="small"
                type="link"
                icon={<AudioOutlined />}
                style={{ paddingInline: 4 }}
                onClick={() => navigate(`/editor/${row.audio_id}`)}
              >
                Mở
              </Button>
            ),
          },
        ]}
        />
      )}
    </div>
  );
}
