import {
  ArrowRightOutlined,
  AudioOutlined,
  BookOutlined,
  CheckCircleOutlined,
  FolderOpenOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Col, Progress, Row, Space, Table, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";

import { useRolePreview } from "../context/RolePreviewContext";
import { PIPELINE_STEPS_STATUS } from "../mocks/sampleData";

const KPI_CARDS = [
  { label: "Giờ audio đã duyệt", value: "12,4 / 40 giờ", hint: "Đạt 31% mục tiêu tháng" },
  { label: "Đoạn chờ xử lý", value: "1.284 đoạn", hint: "48 file trong project" },
  { label: "ASR hiện tại đúng", value: "61% số đoạn", hint: "Chưa tính dấu câu / chữ hoa" },
  { label: "Công gán / 1 giờ audio", value: "3,2 giờ", hint: "Mục tiêu pilot: < 3,0 giờ" },
];

const REVIEWER_ROWS = [
  { key: "r1", user: "reviewer_09", segments: 120, speed: "2,8×", slow: false },
  { key: "r2", user: "reviewer_17", segments: 96, speed: "3,1×", slow: false },
  { key: "r3", user: "reviewer_21", segments: 41, speed: "5,6× · chậm", slow: true },
];

const ASR_ERRORS = [
  { label: "Sai dấu thanh", pct: 38 },
  { label: "Sai từ", pct: 27 },
  { label: "Tên riêng", pct: 19 },
  { label: "Thiếu từ", pct: 16 },
];

export default function DashboardPage() {
  const { role } = useRolePreview();
  const navigate = useNavigate();

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Tổng quan dự án &amp; điểm tắc Pipeline
          </h1>
          <Typography.Text type="secondary">
            Số liệu minh họa · bấm vào bước lỗi màu đỏ để chuyển thẳng tới màn xử lý
          </Typography.Text>
        </div>
        <Button icon={<BookOutlined />} onClick={() => navigate("/guide")}>
          Hướng dẫn sử dụng
        </Button>
      </div>

      {/* Role-aware Quick Start Bar */}
      <Card
        size="small"
        style={{
          borderColor: "var(--color-primary)",
          background: "var(--color-primary-tint)",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div>
            <Typography.Text strong style={{ color: "var(--color-primary-hover)" }}>
              Bắt đầu nhanh hôm nay
            </Typography.Text>
            <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              {role === "annotator" && "Bạn có 1 file đang gán (aud_0042.wav) với 18 đoạn ưu tiên Đỏ."}
              {role === "reviewer" && "Bạn có 4 đoạn được lấy mẫu đang chờ duyệt chéo."}
              {(role === "admin" || role === "super_admin") &&
                "Bước LLM đang có 2 file lỗi và còn 4 file mới chưa giao."}
            </div>
          </div>
          <Space wrap size={8}>
            {role === "annotator" && (
              <Button type="primary" icon={<AudioOutlined />} onClick={() => navigate("/editor/aud_0042")}>
                Tiếp tục gán aud_0042.wav
              </Button>
            )}
            {role === "reviewer" && (
              <Button type="primary" icon={<CheckCircleOutlined />} onClick={() => navigate("/review")}>
                Mở Duyệt chéo (4 đoạn)
              </Button>
            )}
            {(role === "admin" || role === "super_admin") && (
              <>
                <Button danger icon={<FolderOpenOutlined />} onClick={() => navigate("/files")}>
                  Xử lý 2 file lỗi LLM
                </Button>
                <Button type="primary" icon={<ArrowRightOutlined />} onClick={() => navigate("/files")}>
                  Giao 4 file mới
                </Button>
              </>
            )}
          </Space>
        </div>
      </Card>

      <Row gutter={[12, 12]}>
        {KPI_CARDS.map((kpi) => (
          <Col xs={24} sm={12} xl={6} key={kpi.label}>
            <Card size="small" style={{ borderColor: "var(--color-border)" }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {kpi.label}
              </Typography.Text>
              <div
                className="mono"
                style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: "var(--color-text)" }}
              >
                {kpi.value}
              </div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {kpi.hint}
              </Typography.Text>
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small" title="Tiến độ Pipeline · 48 file" style={{ borderColor: "var(--color-border)" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 10,
          }}
        >
          {PIPELINE_STEPS_STATUS.map((step) => {
            const isErr = step.state === "error";
            return (
              <button
                key={step.key}
                type="button"
                onClick={() => navigate("/files")}
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--radius-md)",
                  border: `1px solid ${isErr ? "var(--priority-red)" : "var(--color-border)"}`,
                  background: isErr ? "var(--priority-red-bg)" : "var(--color-bg)",
                  textAlign: "center",
                  cursor: "pointer",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>{step.name}</div>
                <div
                  className="mono"
                  style={{
                    fontSize: 12,
                    marginTop: 2,
                    color: isErr ? "var(--diff-del-text)" : "var(--color-text-muted)",
                  }}
                >
                  {step.progress}
                </div>
              </button>
            );
          })}
        </div>
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          message="Bước LLM có 2 file lỗi (quá timeout). Bấm vào ô LLM ở trên để chuyển sang màn File & Phân công và chạy lại."
        />
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={11}>
          <Card
            size="small"
            title="Năng suất Reviewer hôm nay"
            style={{ borderColor: "var(--color-border)", height: "100%" }}
          >
            <Table
              size="small"
              pagination={false}
              dataSource={REVIEWER_ROWS}
              columns={[
                { title: "Người", dataIndex: "user", key: "user" },
                { title: "Đoạn", dataIndex: "segments", key: "segments", align: "right" },
                {
                  title: "× thời lượng",
                  dataIndex: "speed",
                  key: "speed",
                  render: (val: string, row) =>
                    row.slow ? <Tag color="error">{val}</Tag> : <span className="mono">{val}</span>,
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={13}>
          <Card
            size="small"
            title="Phân bố lỗi của ASR (trên đoạn bị đánh Sai)"
            style={{ borderColor: "var(--color-border)", height: "100%" }}
          >
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              {ASR_ERRORS.map((err) => (
                <div key={err.label}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                    <span>{err.label}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>
                      {err.pct}%
                    </span>
                  </div>
                  <Progress percent={err.pct} showInfo={false} strokeColor="#0891B2" />
                </div>
              ))}
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
