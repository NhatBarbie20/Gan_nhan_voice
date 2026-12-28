import { AudioOutlined, FolderOpenOutlined, ReloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Space, Table, Tabs, Tag } from "antd";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../context/RolePreviewContext";
import { formatDateTimeVN, formatDateVN } from "../utils/datetime";

type AudioFileDetail = components["schemas"]["AudioFileDetail"];
type AuditLogEntry = components["schemas"]["AuditLogEntry"];

const STATUS_TAG: Record<string, { label: string; color: string }> = {
  pending: { label: "Đang xử lý", color: "processing" },
  todo: { label: "Sẵn sàng gán", color: "cyan" },
  done: { label: "Đã nộp", color: "success" },
  failed: { label: "Lỗi", color: "error" },
};

export default function QueuePage() {
  const navigate = useNavigate();
  const { activeProjectId, role } = useAuth();
  const isAdmin = role === "super_admin" || role === "admin";

  const queueQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["my-queue", activeProjectId],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/me/queue?project_id=${activeProjectId}`),
    retry: 1,
  });

  const historyQuery = useQuery<AuditLogEntry[]>({
    queryKey: ["my-history"],
    queryFn: () => apiFetch<AuditLogEntry[]>("/me/history?limit=100"),
    retry: 1,
  });

  const allFiles = queueQuery.data ?? [];
  const todoFiles = allFiles.filter((f) => f.status !== "done");
  const doneFiles = allFiles.filter((f) => f.status === "done");

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <Space size={6}>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>{todoFiles.length} đang chờ</Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>{doneFiles.length} đã nộp</Tag>
        </Space>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            queueQuery.refetch();
            historyQuery.refetch();
          }}
          loading={queueQuery.isFetching || historyQuery.isFetching}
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
              label: `Cần làm (${todoFiles.length})`,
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
                            Tới File &amp; Phân công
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
                      render: (s: string) => {
                        const meta = STATUS_TAG[s] ?? { label: s, color: "default" };
                        return <Tag color={meta.color}>{meta.label}</Tag>;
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
                          Mở Editor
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
            {
              key: "history",
              label: `Lịch sử của tôi (${historyQuery.data?.length ?? 0})`,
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
