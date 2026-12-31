import {
  AudioOutlined,
  CheckCircleOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Input, Progress, Select, Space, Table, Tabs, Tag } from "antd";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../context/RolePreviewContext";
import { formatDateTimeVN, formatDateVN } from "../utils/datetime";

type AudioFileDetail = components["schemas"]["AudioFileDetail"];
type AuditLogEntry = components["schemas"]["AuditLogEntry"];
type ReviewQueueResponse = components["schemas"]["ReviewQueueResponse"];

const STATUS_TAG: Record<string, { label: string; color: string }> = {
  pending: { label: "Đang xử lý", color: "processing" },
  todo: { label: "Chưa nộp đủ", color: "cyan" },
  editing: { label: "Đang làm", color: "processing" },
  in_review: { label: "Chờ duyệt", color: "gold" },
  done: { label: "Đã nộp đủ", color: "success" },
  failed: { label: "Lỗi", color: "error" },
};

function getFileTargetCount(f: AudioFileDetail): number {
  return f.assigned_segment_count ?? f.segment_count ?? 0;
}

function isFileSubmittedComplete(f: AudioFileDetail): boolean {
  const target = getFileTargetCount(f);
  return (
    target > 0 &&
    (f.submitted_segment_count ?? 0) >= target &&
    (f.rejected_segment_count ?? 0) === 0
  );
}

export default function QueuePage() {
  const navigate = useNavigate();
  const { activeProjectId, role } = useAuth();
  const isAdmin = role === "super_admin" || role === "admin";
  const canReview = role === "super_admin" || role === "admin" || role === "reviewer";
  const [searchText, setSearchText] = useState("");
  const [folderFilter, setFolderFilter] = useState("all");

  const queueQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["my-queue", activeProjectId],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/me/queue?project_id=${activeProjectId}`),
    retry: 1,
  });

  const reviewQueueQuery = useQuery<ReviewQueueResponse>({
    queryKey: ["review-queue", activeProjectId],
    queryFn: () =>
      apiFetch<ReviewQueueResponse>(`/projects/${activeProjectId}/reviews/queue`),
    enabled: Boolean(activeProjectId && canReview),
    retry: 1,
  });

  const historyQuery = useQuery<AuditLogEntry[]>({
    queryKey: ["my-history"],
    queryFn: () => apiFetch<AuditLogEntry[]>("/me/history?limit=100"),
    retry: 1,
  });

  const allFiles = useMemo(() => queueQuery.data ?? [], [queueQuery.data]);
  const folderOptions = useMemo(() => {
    const set = new Set<string>();
    for (const f of allFiles) {
      if (f.folder_name) set.add(f.folder_name);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "vi"));
  }, [allFiles]);

  const filteredFiles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allFiles.filter((f) => {
      if (folderFilter === "__ungrouped__" && f.folder_name) return false;
      if (folderFilter !== "all" && folderFilter !== "__ungrouped__" && f.folder_name !== folderFilter) {
        return false;
      }
      if (q) {
        const hay = `${f.name} ${f.folder_name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allFiles, folderFilter, searchText]);

  const todoFiles = useMemo(() => {
    const list = filteredFiles.filter((f) => !isFileSubmittedComplete(f));
    return [...list].sort(
      (a, b) => (b.rejected_segment_count ?? 0) - (a.rejected_segment_count ?? 0),
    );
  }, [filteredFiles]);

  const doneFiles = useMemo(
    () => filteredFiles.filter(isFileSubmittedComplete),
    [filteredFiles],
  );

  const summary = useMemo(() => {
    let remainingSegs = 0;
    let rejectedSegs = 0;
    for (const f of allFiles) {
      const target = getFileTargetCount(f);
      const sub = f.submitted_segment_count ?? 0;
      remainingSegs += Math.max(0, target - sub);
      rejectedSegs += f.rejected_segment_count ?? 0;
    }
    const allTodoCount = allFiles.filter((f) => !isFileSubmittedComplete(f)).length;
    const allDoneCount = allFiles.length - allTodoCount;
    return { allTodoCount, allDoneCount, remainingSegs, rejectedSegs };
  }, [allFiles]);

  const reviewPending = reviewQueueQuery.data?.total_pending ?? 0;

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <Space size={6} wrap>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
            Chưa nộp đủ: <span className="mono">{summary.allTodoCount}</span> file
            {summary.remainingSegs > 0 ? ` · ${summary.remainingSegs} đoạn còn lại` : ""}
          </Tag>
          <Tag color="success" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
            Đã nộp đủ: <span className="mono">{summary.allDoneCount}</span> file
          </Tag>
          {summary.rejectedSegs > 0 && (
            <Tag color="error" style={{ marginInlineEnd: 0 }}>
              Bị trả lại: <span className="mono">{summary.rejectedSegs}</span> đoạn
            </Tag>
          )}
          {canReview && reviewPending > 0 && (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              <span className="mono">{reviewPending}</span> chờ duyệt chéo
            </Tag>
          )}
        </Space>
        <Space size={8} wrap>
          {folderOptions.length > 0 && (
            <Select
              aria-label="Lọc theo thư mục"
              value={folderFilter}
              onChange={setFolderFilter}
              style={{ minWidth: 160 }}
              options={[
                { value: "all", label: "Tất cả thư mục" },
                ...folderOptions.map((name) => ({ value: name, label: name })),
                { value: "__ungrouped__", label: "Chưa phân nhóm" },
              ]}
            />
          )}
          <Input
            allowClear
            prefix={<SearchOutlined aria-hidden="true" />}
            placeholder="Tìm tên file / thư mục..."
            aria-label="Tìm tên file hoặc thư mục"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{ width: 220 }}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              queueQuery.refetch();
              historyQuery.refetch();
              if (canReview) reviewQueueQuery.refetch();
            }}
            loading={
              queueQuery.isFetching ||
              historyQuery.isFetching ||
              reviewQueueQuery.isFetching
            }
          >
            Làm mới
          </Button>
        </Space>
      </div>

      {queueQuery.isError && (
        <Alert type="error" showIcon message={(queueQuery.error as Error).message} />
      )}

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "todo",
              label: `Chưa nộp đủ (${todoFiles.length})`,
              children: (
                <Table
                  size="small"
                  loading={queueQuery.isLoading}
                  rowKey="id"
                  pagination={{ pageSize: 15, showSizeChanger: true, pageSizeOptions: [15, 30, 50] }}
                  dataSource={todoFiles}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="Tất cả file được giao đã được nộp đủ!"
                      >
                        {isAdmin && (
                          <Button type="primary" icon={<FolderOpenOutlined />} onClick={() => navigate("/files")}>
                            Mở File &amp; Giao việc
                          </Button>
                        )}
                      </Empty>
                    ),
                  }}
                  columns={[
                    ...(folderOptions.length > 0
                      ? [
                          {
                            title: "Thư mục",
                            dataIndex: "folder_name",
                            key: "folder_name",
                            width: 150,
                            render: (v?: string | null) =>
                              v ? <Tag style={{ marginInlineEnd: 0 }}>{v}</Tag> : <span style={{ color: "var(--color-text-muted)" }}>—</span>,
                          },
                        ]
                      : []),
                    {
                      title: "File",
                      dataIndex: "name",
                      key: "name",
                      render: (v: string, row) => {
                        const ranges = row.assigned_segment_ranges ?? [];
                        return (
                          <div>
                            <div className="mono" style={{ fontWeight: 500 }}>{v}</div>
                            {ranges.length > 0 && (
                              <div style={{ fontSize: 11.5, color: "var(--color-text-muted)" }}>
                                Đoạn: {ranges.slice(0, 3).join(", ")}
                                {ranges.length > 3 ? "…" : ""}
                              </div>
                            )}
                          </div>
                        );
                      },
                    },
                    {
                      title: "Tiến độ đã nộp",
                      key: "submitted_progress",
                      width: 210,
                      render: (_, row) => {
                        const target = getFileTargetCount(row);
                        const sub = row.submitted_segment_count ?? 0;
                        const pct = target > 0 ? Math.round((sub / target) * 100) : 0;
                        return (
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <Progress
                              percent={pct}
                              size="small"
                              showInfo={false}
                              style={{ width: 90, margin: 0 }}
                              strokeColor={(row.rejected_segment_count ?? 0) > 0 ? "#DC2626" : "#0891B2"}
                            />
                            <span className="mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                              {sub}/{target}đ
                            </span>
                          </div>
                        );
                      },
                    },
                    {
                      title: "Hạn hoàn thành",
                      dataIndex: "due_at",
                      key: "due_at",
                      width: 130,
                      render: (v?: string | null) => (
                        <span className="mono" style={{ fontSize: 12 }}>
                          {formatDateVN(v)}
                        </span>
                      ),
                    },
                    {
                      title: "Trạng thái",
                      dataIndex: "status",
                      key: "status",
                      render: (s: string, row) => {
                        const meta = STATUS_TAG[s] ?? { label: s, color: "default" };
                        return (
                          <Space wrap size={4}>
                            {(row.rejected_segment_count ?? 0) > 0 ? (
                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                Bị trả lại ({row.rejected_segment_count}đ)
                              </Tag>
                            ) : (
                              <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                                {meta.label}
                              </Tag>
                            )}
                            {(row.in_review_segment_count ?? 0) > 0 && (
                              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                                Chờ duyệt ({row.in_review_segment_count}đ)
                              </Tag>
                            )}
                          </Space>
                        );
                      },
                    },
                    {
                      title: "Hành động",
                      key: "action",
                      align: "right",
                      width: 140,
                      render: (_, row) => (
                        <Button
                          type="primary"
                          size="small"
                          icon={<AudioOutlined />}
                          onClick={() => navigate(`/editor/${row.id}`)}
                        >
                          {(row.rejected_segment_count ?? 0) > 0 ? "Sửa trả lại" : "Gán nhãn"}
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: "done",
              label: `Đã nộp đủ (${doneFiles.length})`,
              children: (
                <Table
                  size="small"
                  rowKey="id"
                  pagination={{ pageSize: 15, showSizeChanger: true, pageSizeOptions: [15, 30, 50] }}
                  dataSource={doneFiles}
                  locale={{ emptyText: "Chưa có file nào nộp đủ." }}
                  columns={[
                    ...(folderOptions.length > 0
                      ? [
                          {
                            title: "Thư mục",
                            dataIndex: "folder_name",
                            key: "folder_name",
                            width: 150,
                            render: (v?: string | null) =>
                              v ? <Tag style={{ marginInlineEnd: 0 }}>{v}</Tag> : <span style={{ color: "var(--color-text-muted)" }}>—</span>,
                          },
                        ]
                      : []),
                    {
                      title: "File",
                      dataIndex: "name",
                      key: "name",
                      render: (v: string) => <span className="mono">{v}</span>,
                    },
                    {
                      title: "Xác nhận nộp",
                      key: "segment_count",
                      width: 210,
                      render: (_, row) => {
                        const target = getFileTargetCount(row);
                        const sub = row.submitted_segment_count ?? 0;
                        return (
                          <Tag color="success" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                            Đã nộp đủ <span className="mono">{sub}/{target}</span> đoạn
                          </Tag>
                        );
                      },
                    },
                    {
                      title: "Duyệt chéo",
                      key: "review_state",
                      width: 180,
                      render: (_, row) => {
                        const appr = row.approved_segment_count ?? 0;
                        const inRev = row.in_review_segment_count ?? 0;
                        if (inRev > 0) {
                          return <Tag color="gold" style={{ marginInlineEnd: 0 }}>Chờ duyệt ({inRev}đ)</Tag>;
                        }
                        if (appr > 0) {
                          return <Tag color="success" style={{ marginInlineEnd: 0 }}>Đã duyệt ({appr}đ)</Tag>;
                        }
                        return <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>Sẵn sàng duyệt</span>;
                      },
                    },
                    {
                      title: "",
                      key: "open",
                      align: "right",
                      width: 120,
                      render: (_, row) => (
                        <Button size="small" type="link" onClick={() => navigate(`/editor/${row.id}`)}>
                          Kiểm tra lại
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            ...(canReview
              ? [
                  {
                    key: "to-review",
                    label: `Cần duyệt (${reviewPending})`,
                    children: (
                      <Table
                        size="small"
                        loading={reviewQueueQuery.isLoading}
                        rowKey="audio_id"
                        pagination={{ pageSize: 10 }}
                        dataSource={(reviewQueueQuery.data?.files ?? []).filter(
                          (f) => f.pending_count > 0,
                        )}
                        locale={{
                          emptyText: "Hiện không có đoạn nào chờ bạn duyệt chéo.",
                        }}
                        columns={[
                          {
                            title: "File",
                            dataIndex: "audio_name",
                            key: "audio_name",
                            render: (v: string) => <span className="mono">{v}</span>,
                          },
                          {
                            title: "Chờ duyệt",
                            dataIndex: "pending_count",
                            key: "pending_count",
                            align: "right",
                            width: 120,
                            render: (v: number) => (
                              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                <span className="mono">{v} đoạn</span>
                              </Tag>
                            ),
                          },
                          {
                            title: "Đã duyệt",
                            dataIndex: "approved_count",
                            key: "approved_count",
                            align: "right",
                            width: 110,
                            render: (v: number) => <span className="mono">{v} đoạn</span>,
                          },
                          {
                            title: "Hành động",
                            key: "open_review",
                            align: "right",
                            width: 160,
                            render: () => (
                              <Button
                                type="primary"
                                size="small"
                                icon={<CheckCircleOutlined />}
                                onClick={() => navigate("/review")}
                              >
                                Bắt đầu duyệt
                              </Button>
                            ),
                          },
                        ]}
                      />
                    ),
                  },
                ]
              : []),
            {
              key: "history",
              label: `Lịch sử (${historyQuery.data?.length ?? 0})`,
              children: (
                <Table
                  size="small"
                  loading={historyQuery.isLoading}
                  rowKey="id"
                  pagination={{ pageSize: 12 }}
                  dataSource={historyQuery.data ?? []}
                  locale={{ emptyText: "Chưa có lịch sử thao tác nào." }}
                  columns={[
                    { title: "Đối tượng", dataIndex: "entity", key: "entity", render: (v: string) => <Tag>{v}</Tag> },
                    { title: "Hành động", dataIndex: "action", key: "action", render: (v: string) => <span className="mono">{v}</span> },
                    {
                      title: "Project",
                      dataIndex: "project_id",
                      key: "project_id",
                      render: (v?: string | null) => v || "—",
                    },
                    {
                      title: "Chi tiết",
                      key: "payload",
                      render: (_, row) => (
                        <span className="mono" style={{ fontSize: 11 }}>
                          {JSON.stringify(row.after ?? row.before ?? {})}
                        </span>
                      ),
                    },
                    {
                      title: "Thời gian (GMT+7)",
                      dataIndex: "at",
                      key: "at",
                      width: 170,
                      render: (v?: string | null) => (
                        <span className="mono" style={{ fontSize: 12 }}>
                          {formatDateTimeVN(v)}
                        </span>
                      ),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
