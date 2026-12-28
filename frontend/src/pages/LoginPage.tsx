import { LockOutlined, MailOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Form, Input, Space, Typography } from "antd";
import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../context/RolePreviewContext";

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading, login } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const from =
    (location.state as { from?: { pathname?: string } } | null)?.from?.pathname ?? "/";

  if (!loading && user) {
    return <Navigate to={from === "/login" ? "/" : from} replace />;
  }

  const onFinish = async (values: { email: string; password: string }) => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await login(values.email, values.password);
      navigate(from === "/login" ? "/" : from, { replace: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Đăng nhập thất bại.");
    } finally {
      setSubmitting(false);
    }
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
      <Card style={{ width: "100%", maxWidth: 420, borderColor: "var(--color-border)" }}>
        <Space size={10} align="center" style={{ marginBottom: 8 }}>
          <img
            src="/thinklabel-logo-mark.png"
            alt=""
            width={28}
            height={28}
            style={{ display: "block", flexShrink: 0 }}
          />
          <Typography.Title level={3} style={{ margin: 0, color: "#273869" }}>
            ThinkLabel Studio
          </Typography.Title>
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 20 }}>
          Đăng nhập để tiếp tục
        </Typography.Paragraph>

        {errorMsg && (
          <Alert
            type="error"
            showIcon
            message={errorMsg}
            style={{ marginBottom: 16 }}
          />
        )}

        <Form layout="vertical" onFinish={onFinish} autoComplete="on">
          <Form.Item
            label="Email nội bộ"
            name="email"
            rules={[{ required: true, type: "email", message: "Nhập email hợp lệ" }]}
          >
            <Input
              prefix={<MailOutlined aria-hidden="true" />}
              placeholder="admin@voicelabel.local"
              autoComplete="username"
              size="large"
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
              size="large"
            />
          </Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            block
            size="large"
            loading={submitting}
          >
            Đăng nhập
          </Button>
        </Form>
      </Card>
    </main>
  );
}
