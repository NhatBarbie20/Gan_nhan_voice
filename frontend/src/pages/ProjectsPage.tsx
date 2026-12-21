import { SaveOutlined } from "@ant-design/icons";
import {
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
import { useState } from "react";

import { useRolePreview } from "../context/RolePreviewContext";
import { SEGMENT_TAG_OPTIONS, SPEAKER_ROLE_OPTIONS } from "../mocks/sampleData";

export default function ProjectsPage() {
  const { notify } = useRolePreview();
  const [minSilenceMs, setMinSilenceMs] = useState(300);
  const [targetRange, setTargetRange] = useState<[number, number]>([3, 15]);
  const [maxDurationS, setMaxDurationS] = useState(20);
  const [padMs, setPadMs] = useState(150);
  const [sampleRed, setSampleRed] = useState(100);
  const [sampleYellow, setSampleYellow] = useState(30);
  const [sampleGreen, setSampleGreen] = useState(10);
  const [rejectThreshold, setRejectThreshold] = useState(20);

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Cài đặt project · Hội thoại khám bệnh
          </h1>
          <Typography.Text type="secondary">
            Thay đổi ngưỡng cắt đoạn chỉ áp dụng cho file upload mới hoặc khi chạy lại bước cắt đoạn
          </Typography.Text>
        </div>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          onClick={() => notify("success", "Đã lưu cài đặt project (bản mẫu)")}
        >
          Lưu thay đổi
        </Button>
      </div>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" title="Mục đích dữ liệu &amp; Nhãn (Label schema)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Form layout="vertical">
              <Form.Item label="Mục đích dữ liệu">
                <Checkbox.Group
                  defaultValue={["stt", "diar"]}
                  options={[
                    { label: "STT", value: "stt" },
                    { label: "Diarization", value: "diar" },
                    { label: "TTS (v1.1)", value: "tts" },
                  ]}
                />
              </Form.Item>
              <Form.Item label="Role (gán 1 lần cho speaker, áp cho cả file)">
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  {SPEAKER_ROLE_OPTIONS.map((role) => (
                    <div
                      key={role.key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 10px",
                        border: "1px solid var(--color-border)",
                        borderRadius: "var(--radius-sm)",
                      }}
                    >
                      <Space>
                        <span
                          aria-hidden="true"
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: "50%",
                            background: role.color,
                            display: "inline-block",
                          }}
                        />
                        <span>{role.label}</span>
                      </Space>
                      <kbd className="kbd-key">{role.shortcut}</kbd>
                    </div>
                  ))}
                </Space>
              </Form.Item>
              <Form.Item label="Tag đoạn">
                <Space wrap size={6}>
                  {SEGMENT_TAG_OPTIONS.map((tag) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </Space>
              </Form.Item>
              <Form.Item label="Link quy ước chép lời (Guideline)">
                <Input defaultValue="https://wiki.internal/voicelabel/guideline-v1" />
              </Form.Item>
            </Form>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="Cắt đoạn (VAD), Lấy mẫu duyệt &amp; Model" style={{ borderColor: "var(--color-border)", height: "100%" }}>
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
              <Form.Item label={`Đệm hai đầu: ${padMs} ms`}>
                <Slider min={0} max={500} step={25} value={padMs} onChange={setPadMs} />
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

              <Row gutter={8}>
                <Col span={12}>
                  <Form.Item label="Model ASR (CPU int8)">
                    <Select
                      defaultValue="asr-cpu-int8-tbd"
                      options={[{ value: "asr-cpu-int8-tbd", label: "asr-cpu-int8 (chờ B5)" }]}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item label="Model LLM cục bộ">
                    <Select
                      defaultValue="internal-form-llm"
                      options={[{ value: "internal-form-llm", label: "LLM form nội bộ" }]}
                    />
                  </Form.Item>
                </Col>
              </Row>

              <Form.Item label="Bật diarization (pyannote community-1 offline)" valuePropName="checked" style={{ marginBottom: 0 }}>
                <Switch defaultChecked />
              </Form.Item>
            </Form>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
