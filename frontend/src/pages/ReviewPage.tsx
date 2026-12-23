import { AudioOutlined, FolderOpenOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Space, Typography } from "antd";
import { useNavigate } from "react-router-dom";

export default function ReviewPage() {
  const navigate = useNavigate();

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Duyệt chéo</h1>
        <Typography.Text type="secondary">
          Quy trình duyệt chéo đảm bảo không tự duyệt (reviewer_id ≠ last_editor_id)
        </Typography.Text>
      </div>

      <Alert
        type="info"
        showIcon
        message="Hàng đợi duyệt chéo đa người dùng chưa kích hoạt"
        description="Đã gỡ toàn bộ dữ liệu mẫu. Tính năng lấy mẫu và giao việc duyệt chéo sẽ hoạt động sau khi bật module Auth/Users và phân quyền Reviewer riêng biệt."
      />

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Empty
          description="Chưa có đoạn nào trong hàng đợi duyệt chéo."
        >
          <Space>
            <Button icon={<FolderOpenOutlined />} onClick={() => navigate("/files")}>
              Quản lý File &amp; Pipeline
            </Button>
            <Button type="primary" icon={<AudioOutlined />} onClick={() => navigate("/editor")}>
              Mở Editor gán nhãn
            </Button>
          </Space>
        </Empty>
      </Card>
    </Space>
  );
}
