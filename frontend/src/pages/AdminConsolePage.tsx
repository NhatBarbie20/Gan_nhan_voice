import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Space, Table, Tabs, Tag, Typography } from "antd";
import { useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";

type UserSummary = components["schemas"]["UserSummary"];
type ModelRuntimeStatus = components["schemas"]["ModelRuntimeStatus"];
type AuditLogEntry = components["schemas"]["AuditLogEntry"];

const PROJECT_ID = "proj_01";

const MODEL_STATUS_TAG: Record<string, { label: string; color: string }> = {
  ready: { label: "Sẵn sàng", color: "success" },
  not_ready: { label: "Not ready", color: "warning" },
  missing: { label: "Thiếu", color: "error" },
};

export default function AdminConsolePage() {
  const [userQuery, setUserQuery] = useState("");
  const [auditQuery, setAuditQuery] = useState("");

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
    queryKey: ["audit-logs", PROJECT_ID],
    queryFn: () => apiFetch<AuditLogEntry[]>(`/projects/${PROJECT_ID}/audit-logs?limit=100`),
    retry: 1,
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
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Quản trị hệ thống</h1>
          <Typography.Text type="secondary">
            Trạng thái thực tế của model/engine, tài khoản trong DB và Audit log project {PROJECT_ID}
          </Typography.Text>
        </div>
        <Button icon={<ReloadOutlined />} onClick={refreshAll}>
          Làm mới
        </Button>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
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
                    placeholder="Lọc theo đối tượng, hành động hoặc chi tiết..."
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    style={{ maxWidth: 340 }}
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
                      { title: "Đối tượng", dataIndex: "entity", key: "entity", render: (v: string) => <Tag>{v}</Tag> },
                      { title: "Hành động", dataIndex: "action", key: "action", render: (v: string) => <span className="mono">{v}</span> },
                      {
                        title: "ID",
                        dataIndex: "entity_id",
                        key: "entity_id",
                        render: (v: string) => <span className="mono" style={{ fontSize: 11 }}>{v.slice(0, 12)}</span>,
                      },
                      {
                        title: "Dữ liệu",
                        key: "payload",
                        render: (_, row) => (
                          <span className="mono" style={{ fontSize: 11 }}>
                            {JSON.stringify(row.after ?? row.before ?? {})}
                          </span>
                        ),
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
            {
              key: "users",
              label: `Người dùng (${usersQuery.data?.length ?? 0})`,
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <Input
                    prefix={<SearchOutlined aria-hidden="true" />}
                    placeholder="Tìm theo email hoặc họ tên..."
                    value={userQuery}
                    onChange={(e) => setUserQuery(e.target.value)}
                    style={{ maxWidth: 320 }}
                    allowClear
                  />
                  <Table
                    size="small"
                    loading={usersQuery.isLoading}
                    pagination={false}
                    rowKey="id"
                    dataSource={filteredUsers}
                    locale={{
                      emptyText:
                        "Chưa có tài khoản nào trong DB (module Auth/Users chưa được kích hoạt).",
                    }}
                    columns={[
                      { title: "Email", dataIndex: "email", key: "email", render: (v: string) => <span className="mono">{v}</span> },
                      { title: "Họ tên", dataIndex: "full_name", key: "full_name" },
                      {
                        title: "Quyền",
                        dataIndex: "is_super_admin",
                        key: "is_super_admin",
                        render: (v: boolean) => <Tag color={v ? "cyan" : "default"}>{v ? "Super admin" : "Thành viên"}</Tag>,
                      },
                      {
                        title: "Trạng thái",
                        dataIndex: "active",
                        key: "active",
                        render: (v: boolean) => <Tag color={v ? "success" : "default"}>{v ? "Hoạt động" : "Khóa"}</Tag>,
                      },
                    ]}
                  />
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
