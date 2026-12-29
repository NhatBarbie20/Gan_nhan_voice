import {
  AudioOutlined,
  BookOutlined,
  CheckCircleOutlined,
  DashboardOutlined,
  ExportOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  KeyOutlined,
  LogoutOutlined,
  ProjectOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  SoundOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import {
  Button,
  Dropdown,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import type { MenuProps } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import { ContextualHelpDrawer } from "../components/ContextualHelpDrawer";
import { RouteProgressBar } from "../components/RouteProgressBar";
import { ROLE_LABELS, useAuth, type AppRole } from "../context/RolePreviewContext";
import { prefetchRoute } from "../routes/routeLoaders";

const { Header, Sider, Content } = Layout;

interface NavEntry {
  key: string;
  label: ReactNode;
  icon: ReactNode;
  roles: AppRole[];
  requiresAnyAdmin?: boolean;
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
        label: "Các đoạn được giao",
        icon: <InboxOutlined />,
        roles: ["super_admin", "admin", "reviewer", "annotator"],
      },
      { key: "/editor", label: "Gán nhãn", icon: <AudioOutlined />, roles: ["super_admin", "admin", "reviewer", "annotator"] },
      {
        key: "/review",
        label: "Duyệt chéo",
        icon: <CheckCircleOutlined />,
        roles: ["super_admin", "admin", "reviewer"],
      },
    ],
  },
  {
    key: "manage",
    label: "Quản lý dữ liệu",
    items: [
      { key: "/projects", label: "Cài đặt Project", icon: <ProjectOutlined />, roles: ["super_admin", "admin"] },
      { key: "/files", label: "Dữ liệu & Phân đoạn", icon: <FolderOpenOutlined />, roles: ["super_admin", "admin"] },
      { key: "/exports", label: "QA & Export", icon: <ExportOutlined />, roles: ["super_admin", "admin"] },
    ],
  },
  {
    key: "system",
    label: "Hệ thống",
    items: [
      {
        key: "/accounts",
        label: "Tài khoản & Phân quyền",
        icon: <TeamOutlined />,
        roles: ["super_admin", "admin", "reviewer", "annotator"],
        requiresAnyAdmin: true,
      },
      { key: "/admin", label: "Hệ thống & Audit", icon: <SettingOutlined />, roles: ["super_admin", "admin"] },
      { key: "/tts", label: "Tuyển chọn TTS", icon: <SoundOutlined />, roles: ["super_admin", "admin", "reviewer"] },
      { key: "/guide", label: "Hướng dẫn", icon: <BookOutlined />, roles: ["super_admin", "admin", "reviewer", "annotator"] },
    ],
  },
];

const ROUTE_TITLES: Record<string, string> = {
  "/": "Dashboard",
  "/queue": "Các đoạn được giao",
  "/review": "Duyệt chéo",
  "/projects": "Cài đặt Project",
  "/files": "Dữ liệu & Phân đoạn",
  "/exports": "QA & Export",
  "/accounts": "Tài khoản & Phân quyền",
  "/admin": "Hệ thống & Audit",
  "/tts": "Tuyển chọn TTS",
  "/guide": "Hướng dẫn sử dụng",
};

const ROLE_SHORT_LABELS: Record<string, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  reviewer: "Reviewer",
  annotator: "Annotator",
};

const ROLE_TAG_COLOR: Record<AppRole, string> = {
  super_admin: "purple",
  admin: "cyan",
  reviewer: "gold",
  annotator: "default",
};

export function AppLayout({ children }: { children: ReactNode }) {
  const {
    user,
    role,
    isAnyAdmin,
    activeProjectId,
    setActiveProjectId,
    logout,
    notify,
    liveMessage,
    helpOpen,
    setHelpOpen,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwForm] = Form.useForm<{
    current_password: string;
    new_password: string;
    confirm_password: string;
  }>();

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
    const filtered = group.items.filter((item) =>
      item.requiresAnyAdmin ? isAnyAdmin : item.roles.includes(role),
    );
    if (filtered.length === 0) return null;
    return {
      type: "group" as const,
      key: group.key,
      label: group.label,
      children: filtered.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: (
          <span
            onMouseEnter={() => prefetchRoute(item.key)}
            onFocus={() => prefetchRoute(item.key)}
            style={{ display: "block" }}
          >
            {item.label}
          </span>
        ),
      })),
    };
  }).filter(Boolean) as MenuProps["items"];

  const selectedKey = location.pathname.startsWith("/editor")
    ? "/editor"
    : location.pathname;

  const currentTitle = location.pathname.startsWith("/editor")
    ? "Gán nhãn thoại (Editor)"
    : ROUTE_TITLES[location.pathname] ?? "ThinkLabel Studio";

  const handleChangePassword = async (values: {
    current_password: string;
    new_password: string;
  }) => {
    setPwSaving(true);
    try {
      await apiFetch("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({
          current_password: values.current_password,
          new_password: values.new_password,
        }),
      });
      notify("success", "Đã đổi mật khẩu thành công.");
      setPwModalOpen(false);
      pwForm.resetFields();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Không thể đổi mật khẩu.");
    } finally {
      setPwSaving(false);
    }
  };

  const userMenuItems: MenuProps["items"] = [
    {
      key: "info",
      disabled: true,
      label: (
        <div>
          <div style={{ fontWeight: 600, color: "var(--color-text)" }}>
            {user?.full_name || user?.email}
          </div>
          <div className="mono" style={{ fontSize: 11 }}>
            {user?.email}
          </div>
        </div>
      ),
    },
    { type: "divider" },
    {
      key: "password",
      icon: <KeyOutlined />,
      label: "Đổi mật khẩu",
      onClick: () => setPwModalOpen(true),
    },
    {
      key: "logout",
      icon: <LogoutOutlined />,
      danger: true,
      label: "Đăng xuất",
      onClick: () => {
        logout();
        navigate("/login", { replace: true });
      },
    },
  ];

  const projects = user?.projects ?? [];
  const isGlobalPage = location.pathname === "/accounts";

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
            overflow: "hidden",
          }}
        >
          <img
            src="/thinklabel-logo-mark.png"
            alt=""
            width={24}
            height={24}
            style={{ display: "block", flexShrink: 0 }}
          />
          <Typography.Text
            strong
            style={{
              fontSize: 15,
              fontFamily: "var(--font-heading)",
              color: "#273869",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            ThinkLabel Studio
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
            borderBottom: "1px solid #bae6fd",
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
            {projects.length > 0 && !isGlobalPage && (
              <div className="header-pill">
                <ProjectOutlined
                  aria-hidden="true"
                  style={{ color: "var(--color-primary)", fontSize: 13 }}
                />
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: "var(--color-primary-hover)",
                    whiteSpace: "nowrap",
                  }}
                >
                  Project:
                </span>
                <Select
                  variant="borderless"
                  size="small"
                  className="header-pill-select"
                  aria-label="Chọn project làm việc"
                  value={activeProjectId}
                  style={{ minWidth: 160, maxWidth: 260 }}
                  onChange={setActiveProjectId}
                  options={projects.map((p) => ({
                    value: p.id,
                    label: user?.is_super_admin
                      ? p.name
                      : `${p.name} · ${ROLE_SHORT_LABELS[p.role] ?? p.role}`,
                  }))}
                />
              </div>
            )}
          </Space>

          <Space size={10}>
            <Button
              size="small"
              className="header-pill-btn"
              icon={<QuestionCircleOutlined />}
              onClick={() => setHelpOpen(true)}
            >
              Hướng dẫn
            </Button>
            <Dropdown menu={{ items: userMenuItems }} trigger={["click"]} placement="bottomRight">
              <Button size="small" className="header-pill-btn" icon={<UserOutlined />}>
                <Space size={6}>
                  <span>{user?.full_name || user?.email}</span>
                  <Tag color={ROLE_TAG_COLOR[role]} style={{ marginInlineEnd: 0 }}>
                    {ROLE_LABELS[role]}
                  </Tag>
                </Space>
              </Button>
            </Dropdown>
          </Space>
          <RouteProgressBar />
        </Header>

        <Content
          id="main-content"
          tabIndex={-1}
          style={{ padding: "16px 20px", outline: "none", overflowX: "hidden" }}
        >
          <div className="page-container">{children}</div>
        </Content>
      </Layout>

      <ContextualHelpDrawer />

      <Modal
        title="Đổi mật khẩu"
        open={pwModalOpen}
        onCancel={() => {
          setPwModalOpen(false);
          pwForm.resetFields();
        }}
        onOk={() => pwForm.submit()}
        okText="Lưu mật khẩu"
        cancelText="Hủy"
        confirmLoading={pwSaving}
      >
        <Form form={pwForm} layout="vertical" onFinish={handleChangePassword}>
          <Form.Item
            label="Mật khẩu hiện tại"
            name="current_password"
            rules={[{ required: true, message: "Nhập mật khẩu hiện tại" }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            label="Mật khẩu mới (tối thiểu 6 ký tự)"
            name="new_password"
            rules={[
              { required: true, message: "Nhập mật khẩu mới" },
              { min: 6, message: "Tối thiểu 6 ký tự" },
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            label="Nhập lại mật khẩu mới"
            name="confirm_password"
            dependencies={["new_password"]}
            rules={[
              { required: true, message: "Xác nhận mật khẩu mới" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue("new_password") === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error("Mật khẩu xác nhận không khớp"));
                },
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>

      <div role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {liveMessage}
      </div>
    </Layout>
  );
}
