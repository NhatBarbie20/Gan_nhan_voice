import { SearchOutlined } from "@ant-design/icons";
import { Card, Input, Space, Switch, Table, Tabs, Tag, Typography } from "antd";
import { useState } from "react";

import { useRolePreview } from "../context/RolePreviewContext";

const USERS = [
  { key: "u1", email: "admin@company.local", name: "Nguyễn Quản Trị", role: "Super admin", active: true },
  { key: "u2", email: "reviewer09@company.local", name: "Trần Duyệt", role: "Reviewer", active: true },
  { key: "u3", email: "annotator01@company.local", name: "Lê Gán Nhãn", role: "Annotator", active: true },
];

const INITIAL_MODELS = [
  { key: "m1", kind: "vad", name: "silero-vad", version: "5.1", license: "MIT", enabled: true },
  { key: "m2", kind: "diar", name: "pyannote-community-1", version: "3.1", license: "MIT (offline)", enabled: true },
  { key: "m3", kind: "asr", name: "asr-cpu-int8-tbd", version: "0.1", license: "TBD (chờ B5)", enabled: true },
  { key: "m4", kind: "llm", name: "internal-form-llm", version: "1.0", license: "Internal", enabled: true },
];

const AUDIT = [
  { key: "a1", user: "reviewer_09", entity: "segment", action: "approve", detail: "seg_00012 · in_review -> approved", at: "10:21" },
  { key: "a2", user: "admin", entity: "export", action: "create", detail: "stt jsonl v1", at: "09:10" },
];

export default function AdminConsolePage() {
  const { notify } = useRolePreview();
  const [userQuery, setUserQuery] = useState("");
  const [auditQuery, setAuditQuery] = useState("");
  const [models, setModels] = useState(INITIAL_MODELS);

  const filteredUsers = USERS.filter(
    (u) =>
      u.email.toLowerCase().includes(userQuery.toLowerCase()) ||
      u.name.toLowerCase().includes(userQuery.toLowerCase()),
  );

  const filteredAudit = AUDIT.filter(
    (a) =>
      a.user.toLowerCase().includes(auditQuery.toLowerCase()) ||
      a.detail.toLowerCase().includes(auditQuery.toLowerCase()),
  );

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Quản trị hệ thống</h1>
        <Typography.Text type="secondary">
          Quản lý tài khoản, bật/tắt model cục bộ và tra cứu lịch sử thao tác
        </Typography.Text>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "users",
              label: "Người dùng",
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
                    pagination={false}
                    dataSource={filteredUsers}
                    columns={[
                      { title: "Email", dataIndex: "email", key: "email", render: (v: string) => <span className="mono">{v}</span> },
                      { title: "Họ tên", dataIndex: "name", key: "name" },
                      { title: "Vai trò", dataIndex: "role", key: "role", render: (v: string) => <Tag color="cyan">{v}</Tag> },
                      { title: "Trạng thái", dataIndex: "active", key: "active", render: (v: boolean) => <Tag color={v ? "success" : "default"}>{v ? "Hoạt động" : "Khóa"}</Tag> },
                    ]}
                  />
                </Space>
              ),
            },
            {
              key: "models",
              label: "Cấu hình model",
              children: (
                <Table
                  size="small"
                  pagination={false}
                  dataSource={models}
                  columns={[
                    { title: "Loại", dataIndex: "kind", key: "kind", render: (v: string) => <Tag>{v}</Tag> },
                    { title: "Tên", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                    { title: "Phiên bản", dataIndex: "version", key: "version" },
                    { title: "License", dataIndex: "license", key: "license" },
                    {
                      title: "Trạng thái",
                      dataIndex: "enabled",
                      key: "enabled",
                      render: (v: boolean, row) => (
                        <Switch
                          checked={v}
                          aria-label={`Bật tắt model ${row.name}`}
                          onChange={(checked) => {
                            setModels((prev) =>
                              prev.map((m) => (m.key === row.key ? { ...m, enabled: checked } : m)),
                            );
                            notify("info", `Đã ${checked ? "bật" : "tắt"} model ${row.name} (bản mẫu)`);
                          }}
                        />
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: "audit",
              label: "Audit log",
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <Input
                    prefix={<SearchOutlined aria-hidden="true" />}
                    placeholder="Lọc theo người thao tác hoặc chi tiết..."
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    style={{ maxWidth: 320 }}
                    allowClear
                  />
                  <Table
                    size="small"
                    pagination={false}
                    dataSource={filteredAudit}
                    columns={[
                      { title: "User", dataIndex: "user", key: "user", render: (v: string) => <span className="mono">{v}</span> },
                      { title: "Đối tượng", dataIndex: "entity", key: "entity" },
                      { title: "Hành động", dataIndex: "action", key: "action" },
                      { title: "Chi tiết", dataIndex: "detail", key: "detail" },
                      { title: "Lúc", dataIndex: "at", key: "at" },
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
