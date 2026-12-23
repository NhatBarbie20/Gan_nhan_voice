import { DownloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Checkbox, Col, Radio, Row, Space, Tooltip, Typography } from "antd";
import { useState } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";

type ProjectStatsResponse = components["schemas"]["ProjectStatsResponse"];

const PROJECT_ID = "proj_01";

export default function ExportPage() {
  const [format, setFormat] = useState<"stt" | "rttm" | "asr_eval">("stt");
  const [filters, setFilters] = useState<string[]>(["exclude_pii", "split_by_file"]);

  const statsQuery = useQuery<ProjectStatsResponse>({
    queryKey: ["project-stats", PROJECT_ID],
    queryFn: () => apiFetch<ProjectStatsResponse>(`/projects/${PROJECT_ID}/stats`),
    retry: 1,
  });

  const stats = statsQuery.data;

  const manifestPreview = {
    schema_version: 1,
    project_id: PROJECT_ID,
    format,
    statuses: format === "rttm" ? ["approved", "accepted", "discarded"] : ["approved", "accepted"],
    exclude_tags: filters.includes("exclude_pii") ? ["thông tin cá nhân"] : [],
    split_strategy: filters.includes("split_by_file") ? "by_audio_file (80/10/10)" : "none",
    separate_synthetic: filters.includes("separate_synth"),
    real_totals: {
      files: stats?.files.total ?? 0,
      segments: stats?.segments.total ?? 0,
      labeled_segments: stats?.segments.labeled_count ?? 0,
      accepted_segments: stats?.segments.by_status?.accepted ?? 0,
      total_duration_hours: stats?.files.total_duration_hours ?? 0,
      speakers_count: stats?.speakers_count ?? 0,
    },
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>QA &amp; Export Dataset</h1>
        <Typography.Text type="secondary">
          Số liệu thực tế từ project {PROJECT_ID}. Chỉ xuất đoạn đã duyệt hoặc chấp nhận, luôn kèm manifest.json.
        </Typography.Text>
      </div>

      {statsQuery.isError && (
        <Alert type="error" showIcon message={(statsQuery.error as Error).message} />
      )}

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
                message="Worker đóng gói export (JSONL/RTTM/CSV) chưa triển khai. Hiện tại bạn có thể xem trước số liệu thật trong manifest.json ở bên phải."
              />

              <Tooltip title="Worker export chưa triển khai">
                <Button type="primary" icon={<DownloadOutlined />} disabled>
                  Tạo snapshot export (sắp có)
                </Button>
              </Tooltip>
            </Space>
          </Card>
        </Col>

        <Col xs={24} lg={11}>
          <Card size="small" title="Xem trước manifest.json (số liệu thật)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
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
