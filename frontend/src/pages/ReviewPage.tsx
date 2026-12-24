import { AudioOutlined, InboxOutlined } from "@ant-design/icons";
import { Button, Card, Empty, Space } from "antd";
import { useNavigate } from "react-router-dom";

export default function ReviewPage() {
  const navigate = useNavigate();

  return (
    <Card size="small" style={{ borderColor: "var(--color-border)" }}>
      <Empty
        description="Chưa có đoạn nào chờ duyệt chéo."
      >
        <Space size={8}>
          <Button icon={<InboxOutlined />} onClick={() => navigate("/queue")}>
            Hàng đợi
          </Button>
          <Button type="primary" icon={<AudioOutlined />} onClick={() => navigate("/editor")}>
            Mở Editor
          </Button>
        </Space>
      </Empty>
    </Card>
  );
}
