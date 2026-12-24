import { DeleteOutlined, PlusOutlined, SaveOutlined, UserAddOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Slider,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { SEGMENT_TAG_OPTIONS, SPEAKER_ROLE_OPTIONS } from "../constants/labeling";
import { ROLE_LABELS, useAuth } from "../context/RolePreviewContext";

type Project = components["schemas"]["Project"];
type ProjectMember = components["schemas"]["ProjectMemberResponse"];
type UserSummary = components["schemas"]["UserSummary"];

export default function ProjectsPage() {
  const { activeProjectId, setActiveProjectId, role, refreshMe, notify } = useAuth();
  const isSuperAdmin = role === "super_admin";
  const queryClient = useQueryClient();

  const [purposes, setPurposes] = useState<string[]>(["stt", "diar"]);
  const [guidelineUrl, setGuidelineUrl] = useState("");
  const [minSilenceMs, setMinSilenceMs] = useState(300);
  const [targetRange, setTargetRange] = useState<[number, number]>([3, 15]);
  const [maxDurationS, setMaxDurationS] = useState(20);
  const [padMs, setPadMs] = useState(150);
  const [channelMode, setChannelMode] = useState<"auto" | "mono" | "split">("auto");
  const [vadThreshold, setVadThreshold] = useState(0.5);
  const [minSpeechMs, setMinSpeechMs] = useState(250);
  const [sampleRed, setSampleRed] = useState(100);
  const [sampleYellow, setSampleYellow] = useState(30);
  const [sampleGreen, setSampleGreen] = useState(10);
  const [rejectThreshold, setRejectThreshold] = useState(20);
  const [diarEnabled, setDiarEnabled] = useState(false);

  const [createProjOpen, setCreateProjOpen] = useState(false);
  const [projForm] = Form.useForm<{ name: string; id?: string; description?: string; purposes: string[] }>();

  const [selectedUserId, setSelectedUserId] = useState<string | undefined>(undefined);
  const [selectedRole, setSelectedRole] = useState<"annotator" | "reviewer" | "admin">("annotator");

  const projectsQuery = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: () => apiFetch<Project[]>("/projects"),
    retry: 1,
  });

  const membersQuery = useQuery<ProjectMember[]>({
    queryKey: ["project-members", activeProjectId],
    queryFn: () => apiFetch<ProjectMember[]>(`/projects/${activeProjectId}/members`),
    enabled: Boolean(activeProjectId),
    retry: 1,
  });

  const usersQuery = useQuery<UserSummary[]>({
    queryKey: ["users"],
    queryFn: () => apiFetch<UserSummary[]>("/users"),
    retry: 1,
  });

  const project =
    projectsQuery.data?.find((p) => p.id === activeProjectId) ?? projectsQuery.data?.[0];

  useEffect(() => {
    if (!project) return;
    if (project.purposes) setPurposes(project.purposes);
    setGuidelineUrl(project.guideline_url ?? "");
    const cut = (project.cut_params ?? {}) as Record<string, unknown>;
    if (typeof cut.min_silence_ms === "number") setMinSilenceMs(cut.min_silence_ms);
    if (typeof cut.min_speech_s === "number" && typeof cut.max_speech_s === "number") {
      setTargetRange([cut.min_speech_s, cut.max_speech_s]);
    }
    if (typeof cut.hard_max_s === "number") setMaxDurationS(cut.hard_max_s);
    if (typeof cut.pad_ms === "number") setPadMs(cut.pad_ms);
    if (cut.channel_mode === "auto" || cut.channel_mode === "mono" || cut.channel_mode === "split") {
      setChannelMode(cut.channel_mode);
    }
    if (typeof cut.threshold === "number") setVadThreshold(cut.threshold);
    if (typeof cut.min_speech_ms === "number") setMinSpeechMs(cut.min_speech_ms);
    const rs = (project.review_sampling ?? {}) as Record<string, number>;
    if (typeof rs.red === "number") setSampleRed(rs.red);
    if (typeof rs.yellow === "number") setSampleYellow(rs.yellow);
    if (typeof rs.green === "number") setSampleGreen(rs.green);
    if (typeof rs.reject_threshold === "number") setRejectThreshold(rs.reject_threshold);
    const mc = (project.model_config ?? {}) as Record<string, unknown>;
    if (typeof mc.diarization_enabled === "boolean") setDiarEnabled(mc.diarization_enabled);
  }, [project]);

  const saveMutation = useMutation({
    mutationFn: () =>
      apiFetch<Project>(`/projects/${project?.id ?? activeProjectId}`, {
        method: "PATCH",
        body: JSON.stringify({
          purposes,
          guideline_url: guidelineUrl || null,
          cut_params: {
            min_silence_ms: minSilenceMs,
            min_speech_s: targetRange[0],
            max_speech_s: targetRange[1],
            hard_max_s: maxDurationS,
            pad_ms: padMs,
            channel_mode: channelMode,
            threshold: vadThreshold,
            min_speech_ms: minSpeechMs,
          },
          review_sampling: {
            red: sampleRed,
            yellow: sampleYellow,
            green: sampleGreen,
            reject_threshold: rejectThreshold,
          },
          model_config: {
            diarization_enabled: diarEnabled,
          },
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      notify("success", "Đã lưu cài đặt project vào DB. Ngưỡng VAD mới sẽ áp dụng cho lần chạy tiếp theo.");
    },
    onError: (err: Error) => notify("error", `Không thể lưu cài đặt: ${err.message}`),
  });

  const createProjectMutation = useMutation({
    mutationFn: (values: { name: string; id?: string; description?: string; purposes: string[] }) =>
      apiFetch<Project>("/projects", {
        method: "POST",
        body: JSON.stringify({
          id: values.id?.trim() || undefined,
          name: values.name.trim(),
          description: values.description?.trim() ?? "",
          purposes: values.purposes?.length ? values.purposes : ["stt", "diar"],
        }),
      }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      await refreshMe();
      setActiveProjectId(created.id);
      notify("success", `Đã tạo project "${created.name}" (${created.id}).`);
      setCreateProjOpen(false);
      projForm.resetFields();
    },
    onError: (err: Error) => notify("error", `Không thể tạo project: ${err.message}`),
  });

  const addMemberMutation = useMutation({
    mutationFn: (payload: { user_id: string; role: "admin" | "reviewer" | "annotator" }) =>
      apiFetch<ProjectMember>(`/projects/${activeProjectId}/members`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: (m) => {
      queryClient.invalidateQueries({ queryKey: ["project-members", activeProjectId] });
      notify("success", `Đã gán vai trò ${ROLE_LABELS[m.role as keyof typeof ROLE_LABELS] ?? m.role} cho ${m.email}.`);
      setSelectedUserId(undefined);
    },
    onError: (err: Error) => notify("error", `Không thể cập nhật thành viên: ${err.message}`),
  });

  const removeMemberMutation = useMutation({
    mutationFn: (userId: string) =>
      apiFetch<void>(`/projects/${activeProjectId}/members/${userId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["project-members", activeProjectId] });
      notify("success", "Đã gỡ thành viên khỏi project.");
    },
    onError: (err: Error) => notify("error", `Không thể gỡ thành viên: ${err.message}`),
  });

  const roleList =
    ((project?.label_schema as { roles?: string[] } | undefined)?.roles) ??
    SPEAKER_ROLE_OPTIONS.map((r) => r.label);
  const tagList =
    ((project?.label_schema as { tags?: string[] } | undefined)?.tags) ??
    [...SEGMENT_TAG_OPTIONS];

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Project &amp; Thành viên · {project?.name ?? activeProjectId}
          </h1>
          <Typography.Text type="secondary">
            Quản lý thành viên phân quyền theo project và ngưỡng cắt đoạn Silero VAD
          </Typography.Text>
        </div>
        <Space>
          <Button icon={<PlusOutlined />} onClick={() => setCreateProjOpen(true)}>
            Tạo project
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saveMutation.isPending}
            disabled={!project}
            onClick={() => saveMutation.mutate()}
          >
            Lưu thay đổi
          </Button>
        </Space>
      </div>

      {projectsQuery.isError && (
        <Alert type="error" showIcon message={(projectsQuery.error as Error).message} />
      )}

      {/* Members Card */}
      <Card
        size="small"
        title={`Thành viên project ${activeProjectId} (${membersQuery.data?.length ?? 0})`}
        style={{ borderColor: "var(--color-border)" }}
      >
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <Space wrap>
            <Select
              placeholder="Chọn tài khoản để thêm / đổi vai trò"
              style={{ minWidth: 280 }}
              value={selectedUserId}
              onChange={setSelectedUserId}
              showSearch
              optionFilterProp="label"
              options={(usersQuery.data ?? [])
                .filter((u) => u.active)
                .map((u) => ({
                  value: u.id,
                  label: `${u.full_name || u.email} (${u.email})`,
                }))}
            />
            <Select
              value={selectedRole}
              onChange={setSelectedRole}
              style={{ width: 160 }}
              options={[
                { value: "annotator", label: "Annotator" },
                { value: "reviewer", label: "Reviewer" },
                ...(isSuperAdmin ? [{ value: "admin", label: "Admin project" }] : []),
              ]}
            />
            <Button
              type="primary"
              icon={<UserAddOutlined />}
              disabled={!selectedUserId}
              loading={addMemberMutation.isPending}
              onClick={() => {
                if (!selectedUserId) return;
                addMemberMutation.mutate({ user_id: selectedUserId, role: selectedRole });
              }}
            >
              Thêm / Cập nhật
            </Button>
          </Space>

          <Table
            size="small"
            loading={membersQuery.isLoading}
            rowKey="user_id"
            pagination={false}
            dataSource={membersQuery.data ?? []}
            locale={{ emptyText: "Chưa có thành viên nào trong project này (Super admin luôn có toàn quyền)." }}
            columns={[
              {
                title: "Thành viên",
                key: "member",
                render: (_, row) => (
                  <div>
                    <div style={{ fontWeight: 500 }}>{row.full_name || row.email}</div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                      {row.email}
                    </div>
                  </div>
                ),
              },
              {
                title: "Vai trò trong project",
                dataIndex: "role",
                key: "role",
                render: (r: string) => (
                  <Tag color={r === "admin" ? "cyan" : r === "reviewer" ? "gold" : "default"}>
                    {ROLE_LABELS[r as keyof typeof ROLE_LABELS] ?? r}
                  </Tag>
                ),
              },
              {
                title: "File đang phụ trách",
                dataIndex: "assigned_files_count",
                key: "assigned_files_count",
                align: "right",
              },
              {
                title: "Thao tác",
                key: "actions",
                align: "right",
                render: (_, row) => {
                  const canRemove = isSuperAdmin || row.role !== "admin";
                  if (!canRemove) return null;
                  return (
                    <Popconfirm
                      title={`Gỡ ${row.email} khỏi project?`}
                      okText="Gỡ"
                      cancelText="Hủy"
                      onConfirm={() => removeMemberMutation.mutate(row.user_id)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />}>
                        Gỡ
                      </Button>
                    </Popconfirm>
                  );
                },
              },
            ]}
          />
        </Space>
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" loading={projectsQuery.isLoading} title="Mục đích dữ liệu &amp; Nhãn (Label schema)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Form layout="vertical">
              <Form.Item label="Mục đích dữ liệu">
                <Checkbox.Group
                  value={purposes}
                  onChange={(vals) => setPurposes(vals as string[])}
                  options={[
                    { label: "STT", value: "stt" },
                    { label: "Diarization", value: "diar" },
                    { label: "TTS (v1.1)", value: "tts" },
                  ]}
                />
              </Form.Item>
              <Form.Item label="Role (gán 1 lần cho speaker, áp cho cả file)">
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  {roleList.map((label, idx) => (
                    <div
                      key={label}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 10px",
                        border: "1px solid var(--color-border)",
                        borderRadius: "var(--radius-sm)",
                      }}
                    >
                      <span>{label}</span>
                      <kbd className="kbd-key">Alt+{idx + 1}</kbd>
                    </div>
                  ))}
                </Space>
              </Form.Item>
              <Form.Item label="Tag đoạn">
                <Space wrap size={6}>
                  {tagList.map((tag) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </Space>
              </Form.Item>
              <Form.Item label="Link quy ước chép lời (Guideline)">
                <Input
                  value={guidelineUrl}
                  onChange={(e) => setGuidelineUrl(e.target.value)}
                  placeholder="https://..."
                />
              </Form.Item>
            </Form>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" loading={projectsQuery.isLoading} title="Cắt đoạn (Silero VAD), Lấy mẫu duyệt &amp; Model" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Form layout="vertical">
              <Form.Item label={`Khoảng lặng tối thiểu: ${minSilenceMs} ms`}>
                <Slider min={100} max={1000} step={50} value={minSilenceMs} onChange={setMinSilenceMs} />
              </Form.Item>
              <Form.Item label={`Độ dài đoạn mục tiêu: ${targetRange[0]}–${targetRange[1]} giây`}>
                <Slider
                  range
                  min={1}
                  max={20}
                  value={targetRange}
                  onChange={(v) => setTargetRange(v as [number, number])}
                />
              </Form.Item>
              <Form.Item label={`Độ dài tối đa: ${maxDurationS} giây`}>
                <Slider min={10} max={30} value={maxDurationS} onChange={setMaxDurationS} />
              </Form.Item>
              <Form.Item label={`Đệm hai đầu: ${padMs} ms (tự chia midpoint chống chồng lấn)`}>
                <Slider min={0} max={500} step={25} value={padMs} onChange={setPadMs} />
              </Form.Item>
              <Form.Item label="Chế độ kênh stereo (tham khảo Label Studio splitchannels)">
                <Select
                  value={channelMode}
                  onChange={setChannelMode}
                  options={[
                    {
                      value: "auto",
                      label: "Tự động phát hiện stereo thật (Khuyến nghị — gộp nếu 2 kênh giống nhau)",
                    },
                    {
                      value: "mono",
                      label: "Luôn gộp 1 kênh (splitchannels=false)",
                    },
                    {
                      value: "split",
                      label: "Luôn tách 2 kênh (splitchannels=true — cho ghi âm tổng đài)",
                    },
                  ]}
                />
              </Form.Item>
              <Form.Item label={`Ngưỡng phát hiện thoại (Silero threshold): ${vadThreshold.toFixed(2)}`}>
                <Slider min={0.2} max={0.85} step={0.05} value={vadThreshold} onChange={setVadThreshold} />
              </Form.Item>
              <Form.Item label={`Độ dài thoại tối thiểu (lọc nhiễu vụn): ${minSpeechMs} ms`}>
                <Slider min={100} max={1000} step={50} value={minSpeechMs} onChange={setMinSpeechMs} />
              </Form.Item>

              <Divider style={{ margin: "12px 0" }}>Tỉ lệ lấy mẫu duyệt theo màu</Divider>
              <Row gutter={8}>
                <Col span={6}>
                  <Form.Item label="Đỏ (%)">
                    <InputNumber min={0} max={100} value={sampleRed} onChange={(v) => setSampleRed(v ?? 100)} style={{ width: "100%" }} />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item label="Vàng (%)">
                    <InputNumber min={0} max={100} value={sampleYellow} onChange={(v) => setSampleYellow(v ?? 30)} style={{ width: "100%" }} />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item label="Xanh (%)">
                    <InputNumber min={0} max={100} value={sampleGreen} onChange={(v) => setSampleGreen(v ?? 10)} style={{ width: "100%" }} />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item label="Ngưỡng Reject">
                    <InputNumber min={5} max={100} value={rejectThreshold} onChange={(v) => setRejectThreshold(v ?? 20)} style={{ width: "100%" }} />
                  </Form.Item>
                </Col>
              </Row>

              <Divider style={{ margin: "12px 0" }}>Engine thực tế</Divider>
              <Space direction="vertical" size={6} style={{ width: "100%", marginBottom: 12 }}>
                <div>
                  <Tag color="success">Ready</Tag> <strong>VAD:</strong> Silero VAD ONNX (CPU)
                </div>
                <div>
                  <Tag color="success">Ready</Tag> <strong>ASR:</strong> Thinklabs STT v1 (API cấu hình qua <code>.env</code>)
                </div>
                <div>
                  <Tag color="warning">Not ready</Tag> <strong>Diarization:</strong> pyannote community-1 (chưa tích hợp)
                </div>
                <div>
                  <Tag color="warning">Not ready</Tag> <strong>LLM hậu xử lý:</strong> chưa tích hợp endpoint
                </div>
              </Space>

              <Form.Item label="Bật diarization khi model sẵn sàng" valuePropName="checked" style={{ marginBottom: 0 }}>
                <Switch checked={diarEnabled} onChange={setDiarEnabled} />
              </Form.Item>
            </Form>
          </Card>
        </Col>
      </Row>

      <Modal
        title="Tạo project mới"
        open={createProjOpen}
        onCancel={() => {
          setCreateProjOpen(false);
          projForm.resetFields();
        }}
        onOk={() => projForm.submit()}
        okText="Tạo project"
        cancelText="Hủy"
        confirmLoading={createProjectMutation.isPending}
      >
        <Form
          form={projForm}
          layout="vertical"
          initialValues={{ purposes: ["stt", "diar"] }}
          onFinish={(values) => createProjectMutation.mutate(values)}
        >
          <Form.Item
            label="Tên project"
            name="name"
            rules={[{ required: true, message: "Nhập tên project" }]}
          >
            <Input placeholder="Ví dụ: Khám ngoại trú Q1/2027" />
          </Form.Item>
          <Form.Item label="Mã project (tùy chọn)" name="id">
            <Input placeholder="Để trống để tự sinh mã" />
          </Form.Item>
          <Form.Item label="Mô tả" name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label="Mục đích" name="purposes">
            <Checkbox.Group
              options={[
                { label: "STT", value: "stt" },
                { label: "Diarization", value: "diar" },
                { label: "TTS (v1.1)", value: "tts" },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
