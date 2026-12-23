import { AudioOutlined, FolderOpenOutlined, ReloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Space, Table, Tabs, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";

type AudioFileDetail = components["schemas"]["AudioFileDetail"];

const PROJECT_ID = "proj_01";

const STATUS_TAG: Record<string, { label: string; color: string }> = {
  pending: { label: "Đang xử lý", color: "processing" },
  todo: { label: "Sẵn sàng gán", color: "cyan" },
  done: { label: "Đã nộp", color: "success" },
  failed: { label: "Lỗi", color: "error" },
};

export default function QueuePage() {
  const navigate = useNavigate();

  const audioQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["project-audio", PROJECT_ID],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/projects/${PROJECT_ID}/audio`),
    retry: 1,
  });

  const allFiles = audioQuery.data ?? [];
  const todoFiles = allFiles.filter((f) => f.status === "todo");
  const doneFiles = allFiles.filter((f) => f.status === "done");

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Hàng đợi file cần gán</h1>
          <Typography.Text type="secondary">
            Danh sách thật từ DB project {PROJECT_ID} (tự cập nhật khi có file hoàn tất VAD &amp; ASR)
          </Typography.Text>
        </div>
        <Space>
          <Tag color="cyan">{todoFiles.length} sẵn sàng gán</Tag>
          <Tag color="success">{doneFiles.length} đã nộp</Tag>
          <Button icon={<ReloadOutlined />} onClick={() => audioQuery.refetch()} loading={audioQuery.isFetching}>
            Làm mới
          </Button>
        </Space>
      </div>

      {audioQuery.isError && (
        <Alert type="error" showIcon message={(audioQuery.error as Error).message} />
      )}

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "todo",
              label: `Sẵn sàng gán (${todoFiles.length})`,
              children: (
                <Table
                  size="small"
                  loading={audioQuery.isLoading}
                  rowKey="id"
                  pagination={{ pageSize: 10 }}
                  dataSource={todoFiles}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="Chưa có file nào sẵn sàng gán nhãn."
                      >
                        <Button type="primary" icon={<FolderOpenOutlined />} onClick={() => navigate("/files")}>
                          Tới File &amp; Pipeline
                        </Button>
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
                    { title: "Đoạn VAD", dataIndex: "segment_count", key: "segment_count", align: "right" },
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
                    { title: "Đoạn VAD", dataIndex: "segment_count", key: "segment_count", align: "right" },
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
          ]}
        />
      </Card>
    </Space>
  );
}
