import { AudioOutlined, CheckCircleOutlined } from "@ant-design/icons";
import { Button, Card, Space, Table, Tabs, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";

const MY_TASKS = [
  { key: "t1", file: "aud_0042.wav", type: "Gán nhãn", due: "12/03/2027", red: 18, status: "Đang sửa" },
  { key: "t2", file: "aud_0039.wav", type: "Duyệt chéo", due: "10/03/2027", red: 6, status: "Chờ duyệt" },
];

const HISTORY = [
  { key: "h1", segment: "#12 · aud_0042.wav", action: "Sai – đã sửa", note: "sai phụ âm l/n", time: "10:15" },
  { key: "h2", segment: "#08 · aud_0035.wav", action: "Bị Reject", note: "thiếu từ đệm", time: "09:42" },
];

export default function QueuePage() {
  const navigate = useNavigate();

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Hàng đợi của tôi</h1>
          <Typography.Text type="secondary">
            Ưu tiên xử lý các file sắp đến hạn hoặc có nhiều đoạn Đỏ
          </Typography.Text>
        </div>
        <Space>
          <Tag color="processing">1 file đang gán</Tag>
          <Tag color="warning">1 việc chờ duyệt</Tag>
        </Space>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "todo",
              label: "Việc được giao (2)",
              children: (
                <Table
                  size="small"
                  pagination={false}
                  dataSource={MY_TASKS}
                  columns={[
                    { title: "File", dataIndex: "file", key: "file", render: (v: string) => <span className="mono">{v}</span> },
                    { title: "Loại việc", dataIndex: "type", key: "type" },
                    { title: "Đoạn Đỏ", dataIndex: "red", key: "red", render: (v: number) => <Tag color="error">{v} đỏ</Tag> },
                    { title: "Hạn", dataIndex: "due", key: "due" },
                    { title: "Trạng thái", dataIndex: "status", key: "status" },
                    {
                      title: "Hành động",
                      key: "action",
                      render: (_, row) => (
                        <Button
                          type="primary"
                          size="small"
                          icon={row.type === "Duyệt chéo" ? <CheckCircleOutlined /> : <AudioOutlined />}
                          onClick={() => navigate(row.type === "Duyệt chéo" ? "/review" : "/editor/aud_0042")}
                        >
                          {row.type === "Duyệt chéo" ? "Bắt đầu duyệt" : "Tiếp tục gán"}
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: "history",
              label: "Lịch sử của tôi",
              children: (
                <Table
                  size="small"
                  pagination={false}
                  dataSource={HISTORY}
                  columns={[
                    { title: "Đoạn", dataIndex: "segment", key: "segment" },
                    { title: "Hành động", dataIndex: "action", key: "action" },
                    { title: "Ghi chú / Lý do", dataIndex: "note", key: "note" },
                    { title: "Giờ", dataIndex: "time", key: "time" },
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
