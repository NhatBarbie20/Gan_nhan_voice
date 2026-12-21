import { DownloadOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Checkbox, Col, Radio, Row, Space, Typography } from "antd";
import { useState } from "react";

import { useRolePreview } from "../context/RolePreviewContext";

export default function ExportPage() {
  const { notify } = useRolePreview();
  const [format, setFormat] = useState<"stt" | "rttm" | "asr_eval">("stt");
  const [filters, setFilters] = useState<string[]>(["exclude_pii", "split_by_file"]);

  const manifestPreview = {
    schema_version: 1,
    format,
    statuses: format === "rttm" ? ["approved", "accepted", "discarded"] : ["approved", "accepted"],
    exclude_tags: filters.includes("exclude_pii") ? ["thông tin cá nhân"] : [],
    split_strategy: filters.includes("split_by_file") ? "by_audio_file (80/10/10)" : "none",
    separate_synthetic: filters.includes("separate_synth"),
    estimated_hours: 12.4,
    estimated_speakers: 14,
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>QA &amp; Export Dataset</h1>
        <Typography.Text type="secondary">
          Chỉ xuất đoạn đã duyệt hoặc chấp nhận, luôn kèm manifest.json để tái lập dữ liệu huấn luyện
        </Typography.Text>
      </div>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={13}>
          <Card size="small" title="Cấu hình snapshot export" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Space direction="vertical" size={14} style={{ width: "100%" }}>
              <Radio.Group value={format} onChange={(e) => setFormat(e.target.value)}>
                <Radio.Button value="stt">STT (JSONL + WAV)</Radio.Button>
                <Radio.Button value="rttm">Diarization (RTTM + UEM)</Radio.Button>
                <Radio.Button value="asr_eval">Đánh giá ASR (CSV)</Radio.Button>
              </Radio.Group>

              <Checkbox.Group
                value={filters}
                onChange={(vals) => setFilters(vals as string[])}
                style={{ display: "grid", gap: 8 }}
                options={[
                  { label: 'Loại đoạn có tag "thông tin cá nhân" (khuyến nghị mặc định)', value: "exclude_pii" },
                  { label: "Chia train/val/test theo file (tránh rò rỉ speaker)", value: "split_by_file" },
                  { label: "Tách riêng audio synthetic=true", value: "separate_synth" },
                ]}
              />

              <Alert
                type="info"
                showIcon
                message="Export STT tương thích trực tiếp với NeMo và datasets.load_dataset('json', ...). Export RTTM chấm được bằng pyannote.metrics."
              />

              <Button
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => notify("success", `Đã tạo yêu cầu export định dạng ${format.toUpperCase()} (bản mẫu)`)}
              >
                Tạo snapshot export
              </Button>
            </Space>
          </Card>
        </Col>

        <Col xs={24} lg={11}>
          <Card size="small" title="Xem trước manifest.json" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: 12,
                background: "#F8FAFC",
                border: "1px solid var(--color-border)",
                borderRadius: "var(--radius-sm)",
                fontSize: 12,
                overflowX: "auto",
              }}
            >
              {JSON.stringify(manifestPreview, null, 2)}
            </pre>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
