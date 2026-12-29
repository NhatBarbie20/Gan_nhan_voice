import {
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useAuth } from "../context/RolePreviewContext";
import { formatDateTimeVN } from "../utils/datetime";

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
  const { activeProjectId } = useAuth();
  const navigate = useNavigate();
  const [auditQuery, setAuditQuery] = useState("");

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
    modelsQuery.refetch();
    auditQueryResult.refetch();
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <Typography.Text type="secondary">
          Project: <strong>{activeProjectId}</strong>
        </Typography.Text>
        <Space size={8}>
          <Button icon={<TeamOutlined />} onClick={() => navigate("/accounts")}>
            Quản lý tài khoản
          </Button>
          <Button icon={<ReloadOutlined />} onClick={refreshAll}>
            Làm mới
          </Button>
        </Space>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "models",
              label: `Trạng thái Model (${modelsQuery.data?.length ?? 0})`,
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
                        title: "Thời gian (GMT+7)",
                        dataIndex: "at",
                        key: "at",
                        width: 170,
                        render: (v?: string | null) => (
                          <span className="mono" style={{ fontSize: 12 }}>
                            {formatDateTimeVN(v)}
                          </span>
                        ),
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
