import { BookOutlined, BulbOutlined, ExclamationCircleOutlined } from "@ant-design/icons";
import { Alert, Button, Drawer, Space, Typography } from "antd";
import { useLocation, useNavigate } from "react-router-dom";

import { useRolePreview } from "../context/RolePreviewContext";
import { SCREEN_GUIDES } from "../data/guideData";

export function ContextualHelpDrawer() {
  const { helpOpen, setHelpOpen } = useRolePreview();
  const location = useLocation();
  const navigate = useNavigate();

  const guide =
    SCREEN_GUIDES.find((item) =>
      item.id === "editor"
        ? location.pathname.startsWith("/editor")
        : location.pathname === item.route,
    ) ?? SCREEN_GUIDES[0];

  const openFullGuide = () => {
    setHelpOpen(false);
    navigate(`/guide#${guide.guideHash}`);
  };

  return (
    <Drawer
      title={`Hướng dẫn nhanh: ${guide.title}`}
      open={helpOpen}
      onClose={() => setHelpOpen(false)}
      width={400}
      extra={
        <Button type="link" size="small" icon={<BookOutlined />} onClick={openFullGuide}>
          /guide
        </Button>
      }
      footer={
        <Button type="primary" block icon={<BookOutlined />} onClick={openFullGuide}>
          Xem hướng dẫn đầy đủ (/guide)
        </Button>
      }
    >
      <Space direction="vertical" size={16} style={{ width: "100%" }}>
        <Typography.Paragraph style={{ marginBottom: 0, color: "var(--color-text-muted)" }}>
          {guide.summary}
        </Typography.Paragraph>

        <div>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
            Thao tác chính
          </div>
          <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6, fontSize: 13 }}>
            {guide.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>

        {guide.shortcuts && guide.shortcuts.length > 0 && (
          <div>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
              Phím tắt trên màn này
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {guide.shortcuts.map((sc) => (
                <div
                  key={sc.keys}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "6px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--color-bg)",
                    border: "1px solid var(--color-border)",
                    fontSize: 12,
                  }}
                >
                  <span>{sc.action}</span>
                  <kbd className="kbd-key">{sc.keys}</kbd>
                </div>
              ))}
            </div>
          </div>
        )}

        {guide.warning && (
          <Alert
            type="warning"
            showIcon
            icon={<ExclamationCircleOutlined aria-hidden="true" />}
            message={guide.warning}
          />
        )}

        {guide.tips.length > 0 && (
          <div>
            <div
              style={{
                fontWeight: 600,
                fontSize: 13,
                marginBottom: 6,
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <BulbOutlined aria-hidden="true" style={{ color: "var(--color-primary)" }} />
              Mẹo nhanh
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 12, color: "var(--color-text-muted)" }}>
              {guide.tips.map((tip, i) => (
                <li key={i}>{tip}</li>
              ))}
            </ul>
          </div>
        )}

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Mẹo: Nhấn <kbd className="kbd-key">Shift+?</kbd> bất cứ lúc nào (khi không gõ chữ) để mở
          hoặc đóng bảng trợ giúp này.
        </Typography.Text>
      </Space>
    </Drawer>
  );
}
