import {
  AudioOutlined,
  BookOutlined,
  CheckCircleOutlined,
  DashboardOutlined,
  ExportOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  LogoutOutlined,
  ProjectOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  SoundOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Badge, Button, Layout, Menu, Select, Space, Tag, Typography } from "antd";
import type { MenuProps } from "antd";
import { useEffect, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { ContextualHelpDrawer } from "../components/ContextualHelpDrawer";
import { ROLE_LABELS, useRolePreview, type AppRole } from "../context/RolePreviewContext";

const { Header, Sider, Content } = Layout;

interface NavEntry {
  key: string;
  label: ReactNode;
  icon: ReactNode;
  roles: AppRole[];
}

interface NavGroup {
  key: string;
  label: string;
  items: NavEntry[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    key: "work",
    label: "Làm việc hằng ngày",
    items: [
      { key: "/", label: "Dashboard", icon: <DashboardOutlined />, roles: ["super_admin", "admin", "reviewer", "annotator"] },
      {
        key: "/queue",
        label: (
          <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>Hàng đợi của tôi</span>
            <Badge count={2} size="small" color="#0891B2" />
          </span>
        ),
        icon: <InboxOutlined />,
        roles: ["reviewer", "annotator", "admin"],
      },
      { key: "/editor/aud_0042", label: "Gán nhãn (Editor)", icon: <AudioOutlined />, roles: ["super_admin", "admin", "reviewer", "annotator"] },
      {
        key: "/review",
        label: (
          <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>Duyệt chéo</span>
            <Badge count={4} size="small" color="#D97706" />
          </span>
        ),
        icon: <CheckCircleOutlined />,
        roles: ["super_admin", "admin", "reviewer"],
      },
    ],
  },
  {
    key: "manage",
    label: "Quản lý dữ liệu",
    items: [
      { key: "/projects", label: "Project & Cài đặt", icon: <ProjectOutlined />, roles: ["super_admin", "admin"] },
      { key: "/files", label: "File & Phân công", icon: <FolderOpenOutlined />, roles: ["super_admin", "admin"] },
      { key: "/exports", label: "QA & Export", icon: <ExportOutlined />, roles: ["super_admin", "admin"] },
    ],
  },
  {
    key: "system",
    label: "Hệ thống",
    items: [
      { key: "/admin", label: "Quản trị hệ thống", icon: <SettingOutlined />, roles: ["super_admin", "admin"] },
      { key: "/tts", label: "TTS (v1.1)", icon: <SoundOutlined />, roles: ["super_admin", "admin", "reviewer"] },
    ],
  },
  {
    key: "help",
    label: "Hỗ trợ",
    items: [
      { key: "/guide", label: "Hướng dẫn (/guide)", icon: <BookOutlined />, roles: ["super_admin", "admin", "reviewer", "annotator"] },
    ],
  },
];

const ROUTE_TITLES: Record<string, string> = {
  "/": "Dashboard & Pipeline",
  "/queue": "Hàng đợi của tôi",
  "/review": "Duyệt chéo",
  "/projects": "Project & Cài đặt",
  "/files": "File & Phân công",
  "/exports": "QA & Export Dataset",
  "/admin": "Quản trị hệ thống",
  "/tts": "Pha TTS (v1.1 preview)",
  "/guide": "Hướng dẫn sử dụng",
};

export function AppLayout({ children }: { children: ReactNode }) {
  const { role, setRole, notify, liveMessage, helpOpen, setHelpOpen } = useRolePreview();
  const navigate = useNavigate();
  const location = useLocation();

  // Global Shift+? shortcut to toggle contextual help drawer when not typing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (!isTyping && e.shiftKey && e.key === "?") {
        e.preventDefault();
        setHelpOpen(!helpOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [helpOpen, setHelpOpen]);

  const menuItems: MenuProps["items"] = NAV_GROUPS.map((group) => {
    const filtered = group.items.filter((item) => item.roles.includes(role));
    if (filtered.length === 0) return null;
    return {
      type: "group" as const,
      key: group.key,
      label: group.label,
      children: filtered.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: item.label,
      })),
    };
  }).filter(Boolean) as MenuProps["items"];

  const selectedKey = location.pathname.startsWith("/editor")
    ? "/editor/aud_0042"
    : location.pathname;

  const currentTitle = location.pathname.startsWith("/editor")
    ? "Gán nhãn thoại · aud_0042.wav"
    : ROUTE_TITLES[location.pathname] ?? "VoiceLabel Studio";

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <a href="#main-content" className="skip-link visually-hidden">
        Chuyển tới nội dung chính
      </a>

      <Sider
        width={238}
        breakpoint="lg"
        collapsedWidth={64}
        style={{ borderRight: "1px solid var(--color-border)" }}
      >
        <div
          style={{
            height: 54,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "0 16px",
            borderBottom: "1px solid var(--color-border)",
          }}
        >
          <AudioOutlined
            aria-hidden="true"
            style={{ fontSize: 20, color: "var(--color-primary)" }}
          />
          <Typography.Text strong style={{ fontSize: 15, fontFamily: "var(--font-heading)" }}>
            VoiceLabel Studio
          </Typography.Text>
        </div>
        <nav aria-label="Điều hướng chính">
          <Menu
            mode="inline"
            selectedKeys={[selectedKey]}
            items={menuItems}
            onClick={({ key }) => navigate(key)}
            style={{ borderInlineEnd: 0, paddingBottom: 16 }}
          />
        </nav>
      </Sider>

      <Layout>
        <Header
          style={{
            height: 54,
            padding: "0 20px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            borderBottom: "1px solid var(--color-border)",
            lineHeight: "normal",
            position: "sticky",
            top: 0,
            zIndex: 20,
          }}
        >
          <Space size={10} style={{ minWidth: 0 }}>
            <Typography.Text strong style={{ fontSize: 14, whiteSpace: "nowrap" }}>
              {currentTitle}
            </Typography.Text>
            <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
              On-Premise
            </Tag>
          </Space>

          <Space size={10}>
            <Button
              size="small"
              icon={<QuestionCircleOutlined />}
              onClick={() => setHelpOpen(true)}
            >
              Hướng dẫn (?)
            </Button>
            <Space size={6}>
              <UserOutlined aria-hidden="true" style={{ color: "var(--color-text-muted)" }} />
              <label
                htmlFor="dev-role-select"
                style={{ fontSize: 12, color: "var(--color-text-muted)" }}
              >
                Vai trò:
              </label>
              <Select
                id="dev-role-select"
                size="small"
                value={role}
                style={{ width: 140 }}
                onChange={(value: AppRole) => {
                  setRole(value);
                  notify("info", `Đang xem giao diện vai trò ${ROLE_LABELS[value]}`);
                }}
                options={(Object.keys(ROLE_LABELS) as AppRole[]).map((key) => ({
                  value: key,
                  label: ROLE_LABELS[key],
                }))}
              />
            </Space>
            <Link
              to="/login"
              aria-label="Mở màn đăng nhập"
              style={{ color: "var(--color-text-muted)", display: "inline-flex" }}
            >
              <LogoutOutlined />
            </Link>
          </Space>
        </Header>

        <Content
          id="main-content"
          tabIndex={-1}
          style={{ padding: 20, outline: "none", overflowX: "hidden" }}
        >
          {children}
        </Content>
      </Layout>

      <ContextualHelpDrawer />

      <div role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {liveMessage}
      </div>
    </Layout>
  );
}
