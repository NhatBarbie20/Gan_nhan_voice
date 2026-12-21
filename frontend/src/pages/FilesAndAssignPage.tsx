import { InboxOutlined, ReloadOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Progress,
  Radio,
  Row,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from "antd";
import { useMemo, useState, type Key } from "react";

import { useRolePreview } from "../context/RolePreviewContext";

const UNASSIGNED_FILES = [
  { key: "f1", name: "aud_0044.wav", hours: 1.2, counts: "300 / 180 / 220" },
  { key: "f2", name: "aud_0043.wav", hours: 0.8, counts: "120 / 200 / 160" },
  { key: "f3", name: "aud_0045.wav", hours: 0.6, counts: "90 / 100 / 250" },
  { key: "f4", name: "aud_0048.wav", hours: 1.6, counts: "80 / 300 / 410" },
];

const ERROR_FILES = [
  { key: "e1", name: "aud_0037.wav", step: "LLM", detail: "Quá thời gian phản hồi endpoint LLM nội bộ" },
  { key: "e2", name: "aud_0041.wav", step: "LLM", detail: "Timeout sau 60s khi chuẩn hóa đoạn dài" },
];

const WORKLOAD = [
  { name: "reviewer_09", text: "1,4 + 0,8 giờ", pct: 72 },
  { name: "reviewer_17", text: "2,0 + 0,3 giờ", pct: 80 },
  { name: "reviewer_21", text: "0,6 + 1,5 giờ", pct: 68 },
];

export default function FilesAndAssignPage() {
  const { notify } = useRolePreview();
  const [selectedKeys, setSelectedKeys] = useState<Key[]>(["f1", "f2"]);
  const [splitMode, setSplitMode] = useState("hours");

  const selectedSummary = useMemo(() => {
    const picked = UNASSIGNED_FILES.filter((f) => selectedKeys.includes(f.key));
    const hours = picked.reduce((acc, f) => acc + f.hours, 0);
    return { count: picked.length, hours: hours.toFixed(1).replace(".", ",") };
  }, [selectedKeys]);

  const handleAssign = () => {
    if (selectedSummary.count === 0) {
      notify("warning", "Hãy tick chọn ít nhất 1 file trước khi giao việc.");
      return;
    }
    notify(
      "success",
      `Đã giao ${selectedSummary.count} file (${selectedSummary.hours} giờ) chia đều theo ${splitMode === "hours" ? "giờ audio" : "số đoạn"}.`,
    );
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>File, Upload &amp; Phân công</h1>
        <Typography.Text type="secondary">
          Đưa audio mới lên, xử lý các bước pipeline lỗi và giao file cân tải cho đội gán nhãn
        </Typography.Text>
      </div>

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Upload.Dragger multiple beforeUpload={() => false} accept=".wav,.mp3,.m4a,.json,.ctm,.srt">
          <p className="ant-upload-drag-icon">
            <InboxOutlined aria-hidden="true" style={{ color: "var(--color-primary)" }} />
          </p>
          <p className="ant-upload-text">Kéo thả audio (WAV/MP3/M4A) hoặc transcript cũ (JSON/CTM/SRT)</p>
          <p className="ant-upload-hint">Audio lưu vào MinIO nội bộ và chạy nền qua 6 bước pipeline.</p>
        </Upload.Dragger>
      </Card>

      <Card size="small" title="File đang có lỗi pipeline (2)" style={{ borderColor: "var(--priority-red)" }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Table
            size="small"
            pagination={false}
            dataSource={ERROR_FILES}
            columns={[
              { title: "File", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
              { title: "Bước lỗi", dataIndex: "step", key: "step", render: (v: string) => <Tag color="error">{v}</Tag> },
              { title: "Chi tiết", dataIndex: "detail", key: "detail" },
              {
                title: "Thao tác",
                key: "action",
                render: (_, row) => (
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    onClick={() => notify("info", `Đã xếp hàng chạy lại bước ${row.step} cho ${row.name}`)}
                  >
                    Chạy lại bước {row.step}
                  </Button>
                ),
              },
            ]}
          />
          <Alert
            type="info"
            showIcon
            message="Lưu ý an toàn: Không thể chạy lại bước cắt đoạn (VAD) trên file đã có người gán nhãn sửa (API sẽ chặn bằng lỗi 409)."
          />
        </Space>
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={13}>
          <Card size="small" title="File chưa giao (ưu tiên nhiều đoạn Đỏ)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Table
              size="small"
              pagination={false}
              dataSource={UNASSIGNED_FILES}
              rowSelection={{
                type: "checkbox",
                selectedRowKeys: selectedKeys,
                onChange: setSelectedKeys,
              }}
              columns={[
                { title: "File", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                {
                  title: "Giờ",
                  dataIndex: "hours",
                  key: "hours",
                  align: "right",
                  render: (v: number) => `${String(v).replace(".", ",")}`,
                },
                {
                  title: "Đỏ / Vàng / Xanh",
                  dataIndex: "counts",
                  key: "counts",
                  render: (v: string) => <Tag>{v}</Tag>,
                },
              ]}
            />
          </Card>
        </Col>

        <Col xs={24} lg={11}>
          <Card size="small" title="Tải hiện tại &amp; phân giao thêm" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              {WORKLOAD.map((w) => (
                <div key={w.name}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="mono">{w.name}</span>
                    <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>{w.text}</span>
                  </div>
                  <Progress percent={w.pct} showInfo={false} strokeColor="#0891B2" />
                </div>
              ))}
              <Radio.Group value={splitMode} onChange={(e) => setSplitMode(e.target.value)}>
                <Radio value="hours">Đều theo giờ audio</Radio>
                <Radio value="segments">Theo số đoạn</Radio>
              </Radio.Group>
              <Button type="primary" block onClick={handleAssign}>
                Giao {selectedSummary.count} file ({selectedSummary.hours} giờ) cho 3 reviewer
              </Button>
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
