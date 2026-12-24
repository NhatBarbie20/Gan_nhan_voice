import { SoundOutlined } from "@ant-design/icons";
import { Card, Space, Tag, Typography } from "antd";

export default function TtsPlaceholderPage() {
  return (
    <Card size="small" style={{ borderColor: "var(--color-border)", maxWidth: 680 }}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Space size={8} align="center">
          <SoundOutlined style={{ fontSize: 18, color: "var(--color-primary)" }} aria-hidden="true" />
          <Typography.Title level={4} style={{ margin: 0 }}>
            Tuyển chọn &amp; Đánh giá TTS
          </Typography.Title>
          <Tag color="gold" style={{ marginInlineEnd: 0 }}>v1.1</Tag>
        </Space>
        <Typography.Text type="secondary">
          Chưa kích hoạt ở bản v1.0. Khi có dữ liệu đã duyệt, màn này sẽ hỗ trợ lọc đoạn sạch để huấn luyện TTS và chấm MOS / A/B.
        </Typography.Text>
        <ul style={{ paddingLeft: 18, margin: 0, color: "var(--color-text-muted)", fontSize: 13 }}>
          <li>Một speaker, không nói chồng</li>
          <li>SNR cao, không tag nhiễu hoặc nhạc</li>
          <li>Thời lượng phù hợp và sample rate gốc đầy đủ</li>
        </ul>
      </Space>
    </Card>
  );
}
