import { LockOutlined, MailOutlined } from "@ant-design/icons";
import { Button, Card, Form, Input, Typography } from "antd";
import { useNavigate } from "react-router-dom";

export default function LoginPage() {
  const navigate = useNavigate();

  const onFinish = () => {
    navigate("/");
  };

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 20,
        background: "var(--color-bg)",
      }}
    >
      <Card style={{ width: "100%", maxWidth: 400, borderColor: "var(--color-border)" }}>
        <Typography.Title level={3} style={{ marginBottom: 4 }}>
          VoiceLabel Studio
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 20 }}>
          Đăng nhập nội bộ (on-premise). Tài khoản mới phải đổi mật khẩu lần đầu.
        </Typography.Paragraph>
        <Form layout="vertical" onFinish={onFinish} autoComplete="on">
          <Form.Item
            label="Email nội bộ"
            name="email"
            rules={[{ required: true, type: "email", message: "Nhập email hợp lệ" }]}
          >
            <Input
              prefix={<MailOutlined aria-hidden="true" />}
              placeholder="name@company.local"
              autoComplete="username"
            />
          </Form.Item>
          <Form.Item
            label="Mật khẩu"
            name="password"
            rules={[{ required: true, message: "Nhập mật khẩu" }]}
          >
            <Input.Password
              prefix={<LockOutlined aria-hidden="true" />}
              placeholder="••••••••"
              autoComplete="current-password"
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large">
            Đăng nhập (Xem bản Sprint 0)
          </Button>
        </Form>
      </Card>
    </main>
  );
}
