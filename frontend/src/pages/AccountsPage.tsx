import {
  DeleteOutlined,
  KeyOutlined,
  LockOutlined,
  PlusOutlined,
  ProjectOutlined,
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
  Divider,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useMemo, useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { ROLE_LABELS, useAuth } from "../context/RolePreviewContext";
import { formatDateVN } from "../utils/datetime";

type UserSummary = components["schemas"]["UserSummary"];
type Project = components["schemas"]["Project"];
type ProjectRole = "admin" | "reviewer" | "annotator";
type DraftRole = ProjectRole | "none";

const ROLE_SHORT: Record<string, string> = {
  admin: "Admin",
  reviewer: "Reviewer",
  annotator: "Annotator",
};

interface CreateUserFormValues {
  email: string;
  full_name: string;
  password: string;
  is_super_admin?: boolean;
  project_roles?: { project_id?: string; role?: ProjectRole }[];
}

export default function AccountsPage() {
  const { user: currentUser, refreshMe, notify } = useAuth();
  const isSuperAdmin = Boolean(currentUser?.is_super_admin);
  const queryClient = useQueryClient();

  const [searchText, setSearchText] = useState("");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "locked">("all");

  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserSummary | null>(null);
  const [assignTarget, setAssignTarget] = useState<UserSummary | null>(null);
  const [draftRoles, setDraftRoles] = useState<Record<string, DraftRole>>({});

  const [createForm] = Form.useForm<CreateUserFormValues>();
  const [resetForm] = Form.useForm<{ password: string }>();
  const watchIsSuperAdmin = Form.useWatch("is_super_admin", createForm);
  const watchInitialRoles = Form.useWatch("project_roles", createForm) ?? [];

  const usersQuery = useQuery<UserSummary[]>({
    queryKey: ["users"],
    queryFn: () => apiFetch<UserSummary[]>("/users"),
    retry: 1,
  });

  const projectsQuery = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: () => apiFetch<Project[]>("/projects"),
    retry: 1,
  });

  const manageableProjects = useMemo(() => {
    const all = projectsQuery.data ?? [];
    if (isSuperAdmin) return all;
    const roleMap = currentUser?.project_roles ?? {};
    return all.filter((p) => roleMap[p.id] === "admin");
  }, [projectsQuery.data, isSuperAdmin, currentUser?.project_roles]);

  const allUsers = usersQuery.data ?? [];
  const kpiStats = useMemo(() => {
    const activeCount = allUsers.filter((u) => u.active).length;
    const superCount = allUsers.filter((u) => u.is_super_admin).length;
    const unassignedCount = allUsers.filter(
      (u) => !u.is_super_admin && (u.memberships?.length ?? 0) === 0,
    ).length;
    return { total: allUsers.length, activeCount, superCount, unassignedCount };
  }, [allUsers]);

  const filteredUsers = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allUsers.filter((u) => {
      if (q) {
        const match =
          u.email.toLowerCase().includes(q) ||
          u.full_name.toLowerCase().includes(q) ||
          (u.memberships ?? []).some((m) => m.project_name.toLowerCase().includes(q));
        if (!match) return false;
      }
      if (statusFilter === "active" && !u.active) return false;
      if (statusFilter === "locked" && u.active) return false;

      const memberships = u.memberships ?? [];
      if (projectFilter === "unassigned") {
        if (u.is_super_admin || memberships.length > 0) return false;
      } else if (projectFilter !== "all") {
        if (!u.is_super_admin && !memberships.some((m) => m.project_id === projectFilter)) {
          return false;
        }
      }

      if (roleFilter === "super_admin") {
        if (!u.is_super_admin) return false;
      } else if (roleFilter !== "all") {
        if (!memberships.some((m) => m.role === roleFilter)) return false;
      }

      return true;
    });
  }, [allUsers, searchText, projectFilter, roleFilter, statusFilter]);

  const openAssignDrawer = (target: UserSummary) => {
    const currentMap: Record<string, DraftRole> = {};
    const memberships = target.memberships ?? [];
    for (const p of manageableProjects) {
      const found = memberships.find((m) => m.project_id === p.id);
      currentMap[p.id] = found ? (found.role as ProjectRole) : "none";
    }
    setDraftRoles(currentMap);
    setAssignTarget(target);
  };

  const assignmentDiff = useMemo(() => {
    if (!assignTarget) return { added: 0, updated: 0, removed: 0, changed: [] as { project_id: string; role: ProjectRole | null }[] };
    const existingMap = new Map<string, string>();
    for (const m of assignTarget.memberships ?? []) {
      existingMap.set(m.project_id, m.role);
    }
    let added = 0;
    let updated = 0;
    let removed = 0;
    const changed: { project_id: string; role: ProjectRole | null }[] = [];
    for (const p of manageableProjects) {
      const prev = existingMap.get(p.id) ?? "none";
      const next = draftRoles[p.id] ?? "none";
      if (prev === next) continue;
      if (prev === "none" && next !== "none") {
        added += 1;
        changed.push({ project_id: p.id, role: next });
      } else if (prev !== "none" && next === "none") {
        removed += 1;
        changed.push({ project_id: p.id, role: null });
      } else if (next !== "none") {
        updated += 1;
        changed.push({ project_id: p.id, role: next });
      }
    }
    return { added, updated, removed, changed };
  }, [assignTarget, draftRoles, manageableProjects]);

  const createUserMutation = useMutation({
    mutationFn: (values: CreateUserFormValues) => {
      const validRoles = (values.project_roles ?? [])
        .filter((item): item is { project_id: string; role: ProjectRole } =>
          Boolean(item?.project_id && item?.role),
        )
        .map((item) => ({ project_id: item.project_id, role: item.role }));

      return apiFetch<UserSummary>("/users", {
        method: "POST",
        body: JSON.stringify({
          email: values.email.trim(),
          full_name: values.full_name.trim(),
          password: values.password,
          is_super_admin: Boolean(values.is_super_admin),
          active: true,
          project_roles: values.is_super_admin ? [] : validRoles,
        }),
      });
    },
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      await queryClient.invalidateQueries({ queryKey: ["project-members"] });
      const projCount = created.memberships?.length ?? 0;
      notify(
        "success",
        projCount > 0
          ? `Đã tạo ${created.email} và phân vào ${projCount} project.`
          : `Đã tạo tài khoản ${created.email}.`,
      );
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

  const updateProjectsMutation = useMutation({
    mutationFn: ({
      userId,
      assignments,
    }: {
      userId: string;
      assignments: { project_id: string; role: ProjectRole | null }[];
    }) =>
      apiFetch<UserSummary>(`/users/${userId}/projects`, {
        method: "PUT",
        body: JSON.stringify({ assignments }),
      }),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["users"] });
      await queryClient.invalidateQueries({ queryKey: ["project-members"] });
      if (updated.id === currentUser?.id) {
        await refreshMe();
      }
      notify("success", `Đã cập nhật phân quyền project cho ${updated.email}.`);
      setAssignTarget(null);
    },
    onError: (err: Error) => notify("error", `Không thể lưu phân quyền: ${err.message}`),
  });

  const refreshAll = () => {
    usersQuery.refetch();
    projectsQuery.refetch();
  };

  const diffLabel =
    assignmentDiff.changed.length === 0
      ? "Chưa có thay đổi"
      : [
          assignmentDiff.added > 0 ? `+${assignmentDiff.added} thêm` : null,
          assignmentDiff.updated > 0 ? `${assignmentDiff.updated} đổi vai trò` : null,
          assignmentDiff.removed > 0 ? `-${assignmentDiff.removed} gỡ` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      <div className="page-bar">
        <Space wrap size={8}>
          <Tag style={{ marginInlineEnd: 0 }}>
            Tổng: <span className="mono">{kpiStats.total}</span>
          </Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>
            Hoạt động: <span className="mono">{kpiStats.activeCount}</span>
          </Tag>
          <Tag color={kpiStats.unassignedCount > 0 ? "warning" : "default"} style={{ marginInlineEnd: 0 }}>
            Chưa gán project: <span className="mono">{kpiStats.unassignedCount}</span>
          </Tag>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
            Super admin: <span className="mono">{kpiStats.superCount}</span>
          </Tag>
        </Space>

        <Space size={8}>
          <Button icon={<ReloadOutlined />} onClick={refreshAll} loading={usersQuery.isFetching}>
            Làm mới
          </Button>
          {isSuperAdmin && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreateOpen(true)}
            >
              Tạo tài khoản
            </Button>
          )}
        </Space>
      </div>

      {!isSuperAdmin && (
        <Alert
          type="info"
          showIcon
          message="Bạn có quyền phân tài khoản vào các project mình quản trị (vai trò Annotator hoặc Reviewer). Tạo mới, khóa hoặc đặt lại mật khẩu tài khoản thuộc quyền Super admin."
        />
      )}

      {usersQuery.isError && (
        <Alert type="error" showIcon message={(usersQuery.error as Error).message} />
      )}

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <Input
              prefix={<SearchOutlined aria-hidden="true" />}
              placeholder="Tìm theo email, họ tên hoặc tên project..."
              aria-label="Tìm kiếm tài khoản"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              style={{ width: 290, maxWidth: "100%" }}
              allowClear
            />
            <Select
              aria-label="Lọc theo project"
              value={projectFilter}
              onChange={setProjectFilter}
              style={{ width: 200 }}
              options={[
                { value: "all", label: "Tất cả project" },
                { value: "unassigned", label: "Chưa gán project" },
                ...manageableProjects.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <Select
              aria-label="Lọc theo vai trò"
              value={roleFilter}
              onChange={setRoleFilter}
              style={{ width: 165 }}
              options={[
                { value: "all", label: "Tất cả vai trò" },
                { value: "super_admin", label: "Super admin" },
                { value: "admin", label: "Admin project" },
                { value: "reviewer", label: "Reviewer" },
                { value: "annotator", label: "Annotator" },
              ]}
            />
            <Select
              aria-label="Lọc theo trạng thái"
              value={statusFilter}
              onChange={setStatusFilter}
              style={{ width: 145 }}
              options={[
                { value: "all", label: "Mọi trạng thái" },
                { value: "active", label: "Hoạt động" },
                { value: "locked", label: "Đã khóa" },
              ]}
            />
          </div>

          <Table
            size="middle"
            loading={usersQuery.isLoading}
            rowKey="id"
            dataSource={filteredUsers}
            scroll={{ x: 880 }}
            pagination={{ pageSize: 12 }}
            locale={{ emptyText: "Không có tài khoản nào khớp bộ lọc." }}
            columns={[
              {
                title: "Tài khoản",
                key: "account",
                width: 240,
                render: (_, row) => (
                  <div>
                    <Space size={6}>
                      <span style={{ fontWeight: 600 }}>{row.full_name || row.email}</span>
                      {row.id === currentUser?.id && (
                        <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                          Bạn
                        </Tag>
                      )}
                    </Space>
                    <div
                      className="mono"
                      style={{ fontSize: 12, color: "var(--color-text-muted)" }}
                    >
                      {row.email}
                    </div>
                  </div>
                ),
              },
              {
                title: "Quyền hệ thống",
                dataIndex: "is_super_admin",
                key: "is_super_admin",
                width: 135,
                render: (v: boolean) => (
                  <Tag color={v ? "purple" : "default"} style={{ marginInlineEnd: 0 }}>
                    {v ? "Super admin" : "Người dùng"}
                  </Tag>
                ),
              },
              {
                title: "Project & Vai trò",
                key: "memberships",
                render: (_, row) => {
                  if (row.is_super_admin) {
                    return (
                      <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                        Toàn hệ thống (mọi project)
                      </Tag>
                    );
                  }
                  const list = row.memberships ?? [];
                  if (list.length === 0) {
                    return (
                      <button
                        type="button"
                        className="account-proj-chip account-proj-chip--empty"
                        onClick={() => openAssignDrawer(row)}
                      >
                        Chưa gán project · bấm để phân
                      </button>
                    );
                  }
                  return (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {list.map((m) => (
                        <Tooltip
                          key={m.project_id}
                          title={`${m.project_name} (${m.project_id}) — ${ROLE_LABELS[m.role as keyof typeof ROLE_LABELS] ?? m.role}. Bấm để chỉnh phân quyền.`}
                        >
                          <button
                            type="button"
                            className={`account-proj-chip account-proj-chip--${m.role}`}
                            onClick={() => openAssignDrawer(row)}
                          >
                            <span className="account-proj-name">{m.project_name}</span>
                            <span className="account-proj-role">
                              {ROLE_SHORT[m.role] ?? m.role}
                            </span>
                          </button>
                        </Tooltip>
                      ))}
                    </div>
                  );
                },
              },
              {
                title: "Trạng thái",
                dataIndex: "active",
                key: "active",
                width: 110,
                render: (v: boolean) => (
                  <Tag color={v ? "success" : "error"} style={{ marginInlineEnd: 0 }}>
                    {v ? "Hoạt động" : "Đã khóa"}
                  </Tag>
                ),
              },
              {
                title: "Ngày tạo (GMT+7)",
                dataIndex: "created_at",
                key: "created_at",
                width: 135,
                render: (v?: string | null) => (
                  <span className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                    {formatDateVN(v)}
                  </span>
                ),
              },
              {
                title: "Thao tác",
                key: "actions",
                align: "right",
                width: isSuperAdmin ? 255 : 130,
                fixed: "right",
                render: (_, row) => {
                  const isSelf = row.id === currentUser?.id;
                  return (
                    <Space size={4} style={{ whiteSpace: "nowrap" }}>
                      {row.is_super_admin ? (
                        <Tooltip title="Super admin mặc định có quyền toàn bộ project.">
                          <Button size="small" icon={<ProjectOutlined />} disabled>
                            Phân project
                          </Button>
                        </Tooltip>
                      ) : (
                        <Button
                          size="small"
                          icon={<ProjectOutlined />}
                          onClick={() => openAssignDrawer(row)}
                        >
                          Phân project
                        </Button>
                      )}
                      {isSuperAdmin && (
                        <>
                          <Tooltip title="Đặt lại mật khẩu">
                            <Button
                              size="small"
                              icon={<KeyOutlined />}
                              aria-label={`Đặt lại mật khẩu cho ${row.email}`}
                              onClick={() => setResetTarget(row)}
                            />
                          </Tooltip>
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
                              <Tooltip title={row.active ? "Khóa tài khoản" : "Mở khóa tài khoản"}>
                                <Button
                                  size="small"
                                  danger={row.active}
                                  icon={row.active ? <LockOutlined /> : <UnlockOutlined />}
                                  aria-label={
                                    row.active ? `Khóa ${row.email}` : `Mở khóa ${row.email}`
                                  }
                                />
                              </Tooltip>
                            </Popconfirm>
                          )}
                        </>
                      )}
                    </Space>
                  );
                },
              },
            ]}
          />
        </Space>
      </Card>

      {/* Modal: Create Account with optional multi-project role assignment */}
      <Modal
        title="Tạo tài khoản mới"
        open={createOpen}
        width={560}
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
          initialValues={{ is_super_admin: false, project_roles: [] }}
          onFinish={(values) => createUserMutation.mutate(values)}
        >
          <Form.Item
            label="Email nội bộ"
            name="email"
            rules={[{ required: true, type: "email", message: "Nhập email hợp lệ" }]}
          >
            <Input placeholder="ten.nhanvien@voicelabel.local" autoComplete="off" />
          </Form.Item>
          <Form.Item
            label="Họ tên"
            name="full_name"
            rules={[{ required: true, message: "Nhập họ tên" }]}
          >
            <Input placeholder="Nguyễn Văn An" />
          </Form.Item>
          <Form.Item
            label="Mật khẩu (tối thiểu 6 ký tự)"
            name="password"
            rules={[
              { required: true, message: "Nhập mật khẩu" },
              { min: 6, message: "Tối thiểu 6 ký tự" },
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="is_super_admin" valuePropName="checked" style={{ marginBottom: 8 }}>
            <Checkbox>Cấp quyền Super admin (truy cập mọi project)</Checkbox>
          </Form.Item>

          {!watchIsSuperAdmin && (
            <>
              <Divider style={{ margin: "12px 0" }}>
                Phân vào Project ngay (tùy chọn)
              </Divider>
              <Form.List name="project_roles">
                {(fields, { add, remove }) => (
                  <Space direction="vertical" size={8} style={{ width: "100%" }}>
                    {fields.map(({ key, name, ...restField }) => {
                      const chosenElsewhere = new Set(
                        watchInitialRoles
                          .filter((_, idx) => idx !== name)
                          .map((r) => r?.project_id)
                          .filter(Boolean),
                      );
                      return (
                        <div
                          key={key}
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 150px 32px",
                            gap: 8,
                            alignItems: "center",
                          }}
                        >
                          <Form.Item
                            {...restField}
                            name={[name, "project_id"]}
                            rules={[{ required: true, message: "Chọn project" }]}
                            style={{ marginBottom: 0 }}
                          >
                            <Select
                              placeholder="Chọn project..."
                              showSearch
                              optionFilterProp="label"
                              options={manageableProjects
                                .filter((p) => !chosenElsewhere.has(p.id))
                                .map((p) => ({ value: p.id, label: p.name }))}
                            />
                          </Form.Item>
                          <Form.Item
                            {...restField}
                            name={[name, "role"]}
                            initialValue="annotator"
                            rules={[{ required: true, message: "Chọn vai trò" }]}
                            style={{ marginBottom: 0 }}
                          >
                            <Select
                              options={[
                                { value: "annotator", label: "Annotator" },
                                { value: "reviewer", label: "Reviewer" },
                                ...(isSuperAdmin
                                  ? [{ value: "admin", label: "Admin project" }]
                                  : []),
                              ]}
                            />
                          </Form.Item>
                          <Button
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            aria-label="Xóa dòng project"
                            onClick={() => remove(name)}
                          />
                        </div>
                      );
                    })}
                    <Button
                      block
                      type="dashed"
                      icon={<PlusOutlined />}
                      disabled={fields.length >= manageableProjects.length}
                      onClick={() => add({ role: "annotator" })}
                    >
                      Thêm project cho tài khoản này
                    </Button>
                  </Space>
                )}
              </Form.List>
            </>
          )}
        </Form>
      </Modal>

      {/* Modal: Reset Password */}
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
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Drawer: Multi-project role assignment */}
      <Drawer
        title={assignTarget ? `Phân project: ${assignTarget.full_name || assignTarget.email}` : "Phân project"}
        open={Boolean(assignTarget)}
        onClose={() => setAssignTarget(null)}
        width={560}
        footer={
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <Typography.Text
              role="status"
              aria-live="polite"
              type={assignmentDiff.changed.length > 0 ? undefined : "secondary"}
              style={{ fontSize: 12.5, fontWeight: assignmentDiff.changed.length > 0 ? 600 : 400 }}
            >
              {diffLabel}
            </Typography.Text>
            <Space size={8}>
              <Button onClick={() => setAssignTarget(null)}>Hủy</Button>
              <Button
                type="primary"
                disabled={assignmentDiff.changed.length === 0}
                loading={updateProjectsMutation.isPending}
                onClick={() => {
                  if (!assignTarget) return;
                  updateProjectsMutation.mutate({
                    userId: assignTarget.id,
                    assignments: assignmentDiff.changed,
                  });
                }}
              >
                Lưu phân quyền
              </Button>
            </Space>
          </div>
        }
      >
        {assignTarget && (
          <Space direction="vertical" size={14} style={{ width: "100%" }}>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "var(--radius-sm)",
                background: "var(--color-bg)",
                border: "1px solid var(--color-border)",
              }}
            >
              <div style={{ fontWeight: 600 }}>{assignTarget.full_name || assignTarget.email}</div>
              <div className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                {assignTarget.email}
              </div>
            </div>

            {manageableProjects.length === 0 ? (
              <Alert type="warning" showIcon message="Chưa có project nào bạn có quyền phân thành viên." />
            ) : (
              <Table
                size="small"
                pagination={false}
                rowKey="id"
                dataSource={manageableProjects}
                columns={[
                  {
                    title: "Project",
                    key: "project",
                    render: (_, p) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{p.name}</div>
                        <div
                          className="mono"
                          style={{ fontSize: 11, color: "var(--color-text-muted)" }}
                        >
                          {p.id}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: "Vai trò trong project",
                    key: "role",
                    width: 210,
                    align: "right",
                    render: (_, p) => {
                      const existingRole = (assignTarget.memberships ?? []).find(
                        (m) => m.project_id === p.id,
                      )?.role;
                      const lockedByAdminRole = !isSuperAdmin && existingRole === "admin";
                      const value: DraftRole = draftRoles[p.id] ?? "none";
                      return (
                        <Tooltip
                          title={
                            lockedByAdminRole
                              ? "Chỉ Super admin mới có quyền thay đổi vai trò của Admin project."
                              : undefined
                          }
                        >
                          <Select
                            aria-label={`Vai trò tại ${p.name}`}
                            style={{ width: 185 }}
                            disabled={lockedByAdminRole}
                            value={value}
                            onChange={(next: DraftRole) =>
                              setDraftRoles((prev) => ({ ...prev, [p.id]: next }))
                            }
                            options={[
                              { value: "none", label: "Không tham gia" },
                              { value: "annotator", label: "Annotator" },
                              { value: "reviewer", label: "Reviewer" },
                              ...(isSuperAdmin || existingRole === "admin"
                                ? [{ value: "admin", label: "Admin project" }]
                                : []),
                            ]}
                          />
                        </Tooltip>
                      );
                    },
                  },
                ]}
              />
            )}
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
