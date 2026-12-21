import { Alert, Button, Card, Col, Radio, Row, Space, Tag, Typography } from "antd";

export default function TtsPlaceholderPage() {
  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 20, fontWeight: 700 }}>Pha TTS · Tuyển chọn &amp; Đánh giá</h1>
        <Tag color="gold">Lộ trình v1.1 (Preview)</Tag>
      </div>
      <Alert
        type="info"
        showIcon
        message="TTS không nằm trong điều kiện go-live v1.0. Giao diện dựng khung theo mockup v3 trang 13; schema DB đã tạo sẵn tts_eval_sets & tts_ratings."
      />
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" title="Tuyển chọn · BS_01 (Bác sĩ)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <ul style={{ paddingLeft: 18, margin: "0 0 12px" }}>
              <li>Một speaker, không nói chồng</li>
              <li>SNR ≥ 30 dB, không tag nhiễu</li>
              <li>Dài 1–15 giây, đã duyệt, sample rate ≥ 22,05 kHz</li>
            </ul>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700 }}>42 phút đạt</div>
            <Typography.Text type="secondary">trên 3,1 giờ đã duyệt (số liệu minh họa)</Typography.Text>
            <Button type="primary" block style={{ marginTop: 14 }} disabled>
              Xuất tập TTS (metadata.csv + WAV) · v1.1
            </Button>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Đánh giá · bộ 50 câu kiểm tra (blind A/B)" style={{ borderColor: "var(--color-border)", height: "100%" }}>
            <Typography.Paragraph>
              <strong>Câu 12/50:</strong> Anh đau từ ngày mười lăm tháng ba phải không?
            </Typography.Paragraph>
            <Space direction="vertical" size={10} style={{ width: "100%" }}>
              <div>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Bản A — MOS (độ tự nhiên)</div>
                <Radio.Group defaultValue={4} disabled>
                  {[1, 2, 3, 4, 5].map((n) => <Radio.Button key={n} value={n}>{n}</Radio.Button>)}
                </Radio.Group>
              </div>
              <div>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Bản B — MOS (độ tự nhiên)</div>
                <Radio.Group defaultValue={3} disabled>
                  {[1, 2, 3, 4, 5].map((n) => <Radio.Button key={n} value={n}>{n}</Radio.Button>)}
                </Radio.Group>
              </div>
            </Space>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
