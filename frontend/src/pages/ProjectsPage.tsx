import { SaveOutlined } from "@ant-design/icons";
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
  Row,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { SEGMENT_TAG_OPTIONS, SPEAKER_ROLE_OPTIONS } from "../constants/labeling";
import { useRolePreview } from "../context/RolePreviewContext";

type Project = components["schemas"]["Project"];

const PROJECT_ID = "proj_01";

export default function ProjectsPage() {
  const { notify } = useRolePreview();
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

  const projectsQuery = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: () => apiFetch<Project[]>("/projects"),
    retry: 1,
  });

  const project = projectsQuery.data?.find((p) => p.id === PROJECT_ID) ?? projectsQuery.data?.[0];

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
      apiFetch<Project>(`/projects/${project?.id ?? PROJECT_ID}`, {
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
            Cài đặt project · {project?.name ?? PROJECT_ID}
          </h1>
          <Typography.Text type="secondary">
            Thay đổi ngưỡng cắt đoạn lưu trực tiếp vào DB và áp dụng cho file mới hoặc khi chạy lại bước VAD
          </Typography.Text>
        </div>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={saveMutation.isPending}
          disabled={!project}
          onClick={() => saveMutation.mutate()}
        >
          Lưu thay đổi
        </Button>
      </div>

      {projectsQuery.isError && (
        <Alert type="error" showIcon message={(projectsQuery.error as Error).message} />
      )}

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
    </Space>
  );
}
