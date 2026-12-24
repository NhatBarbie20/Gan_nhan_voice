import {
  KeyOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnlockOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../context/RolePreviewContext";

type UserSummary = components["schemas"]["UserSummary"];
type ModelRuntimeStatus = components["schemas"]["ModelRuntimeStatus"];
type AuditLogEntry = components["schemas"]["AuditLogEntry"];

const MODEL_STATUS_TAG: Record<string, { label: string; color: string }> = {
  ready: { label: "Sẵn sàng", color: "success" },
  not_ready: { label: "Chưa bật", color: "default" },
  missing: { label: "Thiếu", color: "error" },
};

function formatAuditSummary(payload: Record<string, unknown> | null | undefined): string {
  if (!payload) return "—";
  const entries = Object.entries(payload).filter(([, v]) => v !== null && v !== undefined);
  if (entries.length === 0) return "—";
  return entries
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

export default function AdminConsolePage() {
  const { activeProjectId, user: currentUser, notify } = useAuth();
  const isSuperAdmin = Boolean(currentUser?.is_super_admin);
  const queryClient = useQueryClient();

  const [userQuery, setUserQuery] = useState("");
  const [auditQuery, setAuditQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserSummary | null>(null);
  const [createForm] = Form.useForm<{
    email: string;
    full_name: string;
    password: string;
    is_super_admin: boolean;
  }>();
  const [resetForm] = Form.useForm<{ password: string }>();

  const usersQuery = useQuery<UserSummary[]>({
    queryKey: ["users"],
    queryFn: () => apiFetch<UserSummary[]>("/users"),
    retry: 1,
  });

  const modelsQuery = useQuery<ModelRuntimeStatus[]>({
    queryKey: ["models"],
    queryFn: () => apiFetch<ModelRuntimeStatus[]>("/models"),
    retry: 1,
  });

  const auditQueryResult = useQuery<AuditLogEntry[]>({
    queryKey: ["audit-logs", activeProjectId],
    queryFn: () => apiFetch<AuditLogEntry[]>(`/projects/${activeProjectId}/audit-logs?limit=100`),
    retry: 1,
  });

  const createUserMutation = useMutation({
    mutationFn: (values: {
      email: string;
      full_name: string;
      password: string;
      is_super_admin?: boolean;
    }) =>
      apiFetch<UserSummary>("/users", {
        method: "POST",
        body: JSON.stringify({
          email: values.email.trim(),
          full_name: values.full_name.trim(),
          password: values.password,
          is_super_admin: Boolean(values.is_super_admin),
          active: true,
        }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
      notify("success", `Đã tạo tài khoản ${created.email}.`);
      setCreateOpen(false);
      createForm.resetFields();
    },
    onError: (err: Error) => notify("error", `Không thể tạo tài khoản: ${err.message}`),
  });

  const updateUserMutation = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: Record<string, unknown> }) =>
      apiFetch<UserSummary>(`/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
      notify("success", `Đã cập nhật tài khoản ${updated.email}.`);
      setResetTarget(null);
      resetForm.resetFields();
    },
    onError: (err: Error) => notify("error", `Không thể cập nhật: ${err.message}`),
  });

  const filteredUsers = (usersQuery.data ?? []).filter(
    (u) =>
      u.email.toLowerCase().includes(userQuery.toLowerCase()) ||
      u.full_name.toLowerCase().includes(userQuery.toLowerCase()),
  );

  const filteredAudit = (auditQueryResult.data ?? []).filter((a) => {
    const q = auditQuery.toLowerCase();
    return (
      a.entity.toLowerCase().includes(q) ||
      a.action.toLowerCase().includes(q) ||
      a.entity_id.toLowerCase().includes(q) ||
      (a.user_email ?? "").toLowerCase().includes(q) ||
      (a.user_name ?? "").toLowerCase().includes(q) ||
      JSON.stringify(a.after ?? a.before ?? {}).toLowerCase().includes(q)
    );
  });

  const refreshAll = () => {
    usersQuery.refetch();
    modelsQuery.refetch();
    auditQueryResult.refetch();
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <Typography.Text type="secondary">
          Project: <strong>{activeProjectId}</strong>
        </Typography.Text>
        <Button icon={<ReloadOutlined />} onClick={refreshAll}>
          Làm mới
        </Button>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "users",
              label: `Người dùng (${usersQuery.data?.length ?? 0})`,
              children: (
                <Space direction="vertical" size={12} style={{ width: "100%" }}>
                  {!isSuperAdmin && (
                    <Alert
                      type="info"
                      showIcon
                      message="Chế độ chỉ đọc"
                      description="Chỉ Super admin mới có quyền tạo, khóa hoặc đặt lại mật khẩu tài khoản. Bạn vẫn có thể thêm người dùng vào project tại trang Project & Thành viên."
                    />
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <Input
                      prefix={<SearchOutlined aria-hidden="true" />}
                      placeholder="Tìm theo email hoặc họ tên..."
                      value={userQuery}
                      onChange={(e) => setUserQuery(e.target.value)}
                      style={{ maxWidth: 320 }}
                      allowClear
                    />
                    {isSuperAdmin && (
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => setCreateOpen(true)}
                      >
                        Tạo tài khoản
                      </Button>
                    )}
                  </div>
                  <Table
                    size="small"
                    loading={usersQuery.isLoading}
                    pagination={{ pageSize: 10 }}
                    rowKey="id"
                    dataSource={filteredUsers}
                    locale={{ emptyText: "Chưa có tài khoản nào." }}
                    columns={[
                      {
                        title: "Email",
                        dataIndex: "email",
                        key: "email",
                        render: (v: string) => <span className="mono">{v}</span>,
                      },
                      { title: "Họ tên", dataIndex: "full_name", key: "full_name" },
                      {
                        title: "Quyền hệ thống",
                        dataIndex: "is_super_admin",
                        key: "is_super_admin",
                        render: (v: boolean) => (
                          <Tag color={v ? "purple" : "default"}>
                            {v ? "Super admin" : "Thành viên"}
                          </Tag>
                        ),
                      },
                      {
                        title: "Trạng thái",
                        dataIndex: "active",
                        key: "active",
                        render: (v: boolean) => (
                          <Tag color={v ? "success" : "error"}>{v ? "Hoạt động" : "Đã khóa"}</Tag>
                        ),
                      },
                      ...(isSuperAdmin
                        ? [
                            {
                              title: "Thao tác",
                              key: "actions",
                              align: "right" as const,
                              render: (_: unknown, row: UserSummary) => {
                                const isSelf = row.id === currentUser?.id;
                                return (
                                  <Space size={4}>
                                    <Button
                                      size="small"
                                      icon={<KeyOutlined />}
                                      onClick={() => setResetTarget(row)}
                                    >
                                      Đặt lại MK
                                    </Button>
                                    {!isSelf && (
                                      <Popconfirm
                                        title={
                                          row.active
                                            ? `Khóa tài khoản ${row.email}?`
                                            : `Mở khóa tài khoản ${row.email}?`
                                        }
                                        okText={row.active ? "Khóa" : "Mở khóa"}
                                        cancelText="Hủy"
                                        onConfirm={() =>
                                          updateUserMutation.mutate({
                                            userId: row.id,
                                            body: { active: !row.active },
                                          })
                                        }
                                      >
                                        <Button
                                          size="small"
                                          danger={row.active}
                                          icon={row.active ? <LockOutlined /> : <UnlockOutlined />}
                                        >
                                          {row.active ? "Khóa" : "Mở"}
                                        </Button>
                                      </Popconfirm>
                                    )}
                                  </Space>
                                );
                              },
                            },
                          ]
                        : []),
                    ]}
                  />
                </Space>
              ),
            },
            {
              key: "models",
              label: `Cấu hình model (${modelsQuery.data?.length ?? 0})`,
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  {modelsQuery.isError && (
                    <Alert type="error" showIcon message={(modelsQuery.error as Error).message} />
                  )}
                  <Table
                    size="small"
                    loading={modelsQuery.isLoading}
                    pagination={false}
                    rowKey="key"
                    dataSource={modelsQuery.data ?? []}
                    columns={[
                      { title: "Bước", dataIndex: "kind", key: "kind", render: (v: string) => <Tag>{v}</Tag> },
                      { title: "Engine / Model", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                      {
                        title: "Trạng thái",
                        dataIndex: "status",
                        key: "status",
                        render: (v: string) => {
                          const meta = MODEL_STATUS_TAG[v] ?? { label: v, color: "default" };
                          return <Tag color={meta.color}>{meta.label}</Tag>;
                        },
                      },
                      { title: "Chi tiết runtime", dataIndex: "detail", key: "detail" },
                    ]}
                  />
                </Space>
              ),
            },
            {
              key: "audit",
              label: `Audit log (${auditQueryResult.data?.length ?? 0})`,
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <Input
                    prefix={<SearchOutlined aria-hidden="true" />}
                    placeholder="Lọc theo người thao tác, đối tượng, hành động..."
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    style={{ maxWidth: 360 }}
                    allowClear
                  />
                  <Table
                    size="small"
                    loading={auditQueryResult.isLoading}
                    pagination={{ pageSize: 12 }}
                    rowKey="id"
                    dataSource={filteredAudit}
                    locale={{ emptyText: "Chưa có sự kiện nào trong Audit log." }}
                    columns={[
                      {
                        title: "Người thao tác",
                        key: "actor",
                        render: (_, row) =>
                          row.user_name || row.user_email ? (
                            <div>
                              <div style={{ fontSize: 12, fontWeight: 500 }}>
                                {row.user_name || row.user_email}
                              </div>
                              {row.user_email && (
                                <div className="mono" style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                                  {row.user_email}
                                </div>
                              )}
                            </div>
                          ) : (
                            <Tag>Hệ thống</Tag>
                          ),
                      },
                      { title: "Đối tượng", dataIndex: "entity", key: "entity", render: (v: string) => <Tag>{v}</Tag> },
                      { title: "Hành động", dataIndex: "action", key: "action", render: (v: string) => <span className="mono">{v}</span> },
                      {
                        title: "ID",
                        dataIndex: "entity_id",
                        key: "entity_id",
                        render: (v: string) => <span className="mono" style={{ fontSize: 11 }}>{v.slice(0, 12)}</span>,
                      },
                      {
                        title: "Chi tiết",
                        key: "payload",
                        render: (_, row) => {
                          const summary = formatAuditSummary(row.after ?? row.before);
                          return (
                            <Tooltip title={summary}>
                              <span className="audit-kv">{summary}</span>
                            </Tooltip>
                          );
                        },
                      },
                      {
                        title: "Thời gian",
                        dataIndex: "at",
                        key: "at",
                        render: (v?: string | null) => (v ? new Date(v).toLocaleString("vi-VN") : "—"),
                      },
                    ]}
                  />
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title="Tạo tài khoản mới"
        open={createOpen}
        onCancel={() => {
          setCreateOpen(false);
          createForm.resetFields();
        }}
        onOk={() => createForm.submit()}
        okText="Tạo tài khoản"
        cancelText="Hủy"
        confirmLoading={createUserMutation.isPending}
      >
        <Form
          form={createForm}
          layout="vertical"
          onFinish={(values) => createUserMutation.mutate(values)}
        >
          <Form.Item
            label="Email nội bộ"
            name="email"
            rules={[{ required: true, type: "email", message: "Nhập email hợp lệ" }]}
          >
            <Input placeholder="user@voicelabel.local" />
          </Form.Item>
          <Form.Item
            label="Họ tên"
            name="full_name"
            rules={[{ required: true, message: "Nhập họ tên" }]}
          >
            <Input placeholder="Nguyễn Văn A" />
          </Form.Item>
          <Form.Item
            label="Mật khẩu (tối thiểu 6 ký tự)"
            name="password"
            rules={[
              { required: true, message: "Nhập mật khẩu" },
              { min: 6, message: "Tối thiểu 6 ký tự" },
            ]}
          >
            <Input.Password />
          </Form.Item>
          <Form.Item name="is_super_admin" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Checkbox>Cấp quyền Super admin (toàn hệ thống)</Checkbox>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`Đặt lại mật khẩu: ${resetTarget?.email ?? ""}`}
        open={Boolean(resetTarget)}
        onCancel={() => {
          setResetTarget(null);
          resetForm.resetFields();
        }}
        onOk={() => resetForm.submit()}
        okText="Cập nhật"
        cancelText="Hủy"
        confirmLoading={updateUserMutation.isPending}
      >
        <Form
          form={resetForm}
          layout="vertical"
          onFinish={(values) => {
            if (!resetTarget) return;
            updateUserMutation.mutate({
              userId: resetTarget.id,
              body: { password: values.password },
            });
          }}
        >
          <Form.Item
            label="Mật khẩu mới (tối thiểu 6 ký tự)"
            name="password"
            rules={[
              { required: true, message: "Nhập mật khẩu mới" },
              { min: 6, message: "Tối thiểu 6 ký tự" },
            ]}
          >
            <Input.Password />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
