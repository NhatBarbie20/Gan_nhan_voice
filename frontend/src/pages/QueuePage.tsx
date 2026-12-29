import { AudioOutlined, CheckCircleOutlined, FolderOpenOutlined, ReloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Space, Table, Tabs, Tag } from "antd";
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
  todo: { label: "Sẵn sàng gán", color: "cyan" },
  editing: { label: "Đang sửa", color: "processing" },
  in_review: { label: "Chờ duyệt", color: "gold" },
  done: { label: "Đã nộp", color: "success" },
  failed: { label: "Lỗi", color: "error" },
};

export default function QueuePage() {
  const navigate = useNavigate();
  const { activeProjectId, role } = useAuth();
  const isAdmin = role === "super_admin" || role === "admin";
  const canReview = role === "super_admin" || role === "admin" || role === "reviewer";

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

  const allFiles = queueQuery.data ?? [];
  const todoFiles = allFiles.filter(
    (f) => f.status !== "done" || (f.rejected_segment_count ?? 0) > 0,
  );
  const doneFiles = allFiles.filter(
    (f) => f.status === "done" && (f.rejected_segment_count ?? 0) === 0,
  );
  const reviewPending = reviewQueueQuery.data?.total_pending ?? 0;

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <Space size={6}>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>{todoFiles.length} đang chờ</Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>{doneFiles.length} đã nộp</Tag>
          {canReview && reviewPending > 0 && (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              {reviewPending} chờ duyệt chéo
            </Tag>
          )}
        </Space>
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
      </div>

      {queueQuery.isError && (
        <Alert type="error" showIcon message={(queueQuery.error as Error).message} />
      )}

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "todo",
              label: `Cần gán nhãn (${todoFiles.length})`,
              children: (
                <Table
                  size="small"
                  loading={queueQuery.isLoading}
                  rowKey="id"
                  pagination={{ pageSize: 10 }}
                  dataSource={todoFiles}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="Chưa có file nào được giao cho bạn."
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
                    { title: "File", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                    {
                      title: "Thời lượng",
                      dataIndex: "duration_s",
                      key: "duration_s",
                      render: (v?: number | null) => (v ? `${v.toFixed(1)} s` : "—"),
                    },
                    {
                      title: "Đoạn được giao",
                      key: "segment_count",
                      align: "right",
                      render: (_, row) => {
                        const total = row.segment_count ?? 0;
                        const mine = row.assigned_segment_count;
                        const ranges = row.assigned_segment_ranges ?? [];
                        const rangeLabel = ranges.length > 0 ? ranges.slice(0, 2).join(", ") : "";
                        if (mine !== null && mine !== undefined && mine < total) {
                          return (
                            <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                              {rangeLabel ? `${rangeLabel} · ` : ""}
                              <span className="mono">{mine}/{total}đ</span>
                            </Tag>
                          );
                        }
                        return (
                          <span className="mono">
                            {rangeLabel ? `${rangeLabel} · ` : ""}
                            {total} đoạn
                          </span>
                        );
                      },
                    },
                    {
                      title: "Hạn hoàn thành",
                      dataIndex: "due_at",
                      key: "due_at",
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
                            <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                              {meta.label}
                            </Tag>
                            {(row.rejected_segment_count ?? 0) > 0 && (
                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                Bị trả lại ({row.rejected_segment_count}đ)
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
                      render: (_, row) => (
                        <Button
                          type="primary"
                          size="small"
                          icon={<AudioOutlined />}
                          onClick={() => navigate(`/editor/${row.id}`)}
                        >
                          Bắt đầu gán
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: "done",
              label: `Đã nộp (${doneFiles.length})`,
              children: (
                <Table
                  size="small"
                  rowKey="id"
                  pagination={{ pageSize: 10 }}
                  dataSource={doneFiles}
                  locale={{ emptyText: "Chưa có file nào được nộp." }}
                  columns={[
                    { title: "File", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                    {
                      title: "Đoạn được giao",
                      key: "segment_count",
                      align: "right",
                      render: (_, row) => {
                        const total = row.segment_count ?? 0;
                        const mine = row.assigned_segment_count;
                        const ranges = row.assigned_segment_ranges ?? [];
                        const rangeLabel = ranges.length > 0 ? ranges.slice(0, 2).join(", ") : "";
                        if (mine !== null && mine !== undefined && mine < total) {
                          return (
                            <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                              {rangeLabel ? `${rangeLabel} · ` : ""}
                              <span className="mono">{mine}/{total}đ</span>
                            </Tag>
                          );
                        }
                        return (
                          <span className="mono">
                            {rangeLabel ? `${rangeLabel} · ` : ""}
                            {total} đoạn
                          </span>
                        );
                      },
                    },
                    {
                      title: "Trạng thái",
                      dataIndex: "status",
                      key: "status",
                      render: () => <Tag color="success">Đã nộp</Tag>,
                    },
                    {
                      title: "",
                      key: "open",
                      align: "right",
                      render: (_, row) => (
                        <Button size="small" type="link" onClick={() => navigate(`/editor/${row.id}`)}>
                          Xem lại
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
