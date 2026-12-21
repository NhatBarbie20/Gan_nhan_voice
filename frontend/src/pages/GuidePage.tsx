import {
  ArrowRightOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Input,
  Row,
  Space,
  Steps,
  Table,
  Tabs,
  Tag,
  Typography,
} from "antd";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useRolePreview } from "../context/RolePreviewContext";
import {
  FAQ_ITEMS,
  PRIORITY_RULES,
  ROLE_WORKFLOWS,
  SCREEN_GUIDES,
  SHORTCUT_ITEMS,
} from "../data/guideData";

const SEGMENT_STATES = [
  { name: "Chờ xử lý", desc: "Pipeline 6 bước đang chạy", color: "default" },
  { name: "Chờ gán nhãn", desc: "Có bản ASR + LLM", color: "blue" },
  { name: "Đang sửa", desc: "Annotator sửa / bị Reject / mới tách-ghép", color: "processing" },
  { name: "Chờ duyệt", desc: "Bị lấy mẫu gửi Reviewer khác", color: "warning" },
  { name: "Chấp nhận", desc: "Không bị lấy mẫu → xuất được", color: "cyan" },
  { name: "Đã duyệt", desc: "Reviewer Approve → xuất được", color: "success" },
  { name: "Loại bỏ", desc: "Không phải tiếng nói", color: "error" },
];

export default function GuidePage() {
  const { role } = useRolePreview();
  const navigate = useNavigate();
  const location = useLocation();

  const [activeRoleTab, setActiveRoleTab] = useState<string>(role);
  const [query, setQuery] = useState("");

  useEffect(() => {
    setActiveRoleTab(role);
  }, [role]);

  // Smooth scroll to hash anchor (#workflow, #screens, #rules, #shortcuts, #faq)
  useEffect(() => {
    if (!location.hash) return;
    const id = location.hash.slice(1);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [location.hash]);

  const q = query.trim().toLowerCase();

  const filteredScreens = useMemo(
    () =>
      SCREEN_GUIDES.filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          s.summary.toLowerCase().includes(q) ||
          s.steps.some((st) => st.toLowerCase().includes(q)),
      ),
    [q],
  );

  const filteredShortcuts = useMemo(
    () =>
      SHORTCUT_ITEMS.filter(
        (sc) =>
          !q ||
          sc.keys.toLowerCase().includes(q) ||
          sc.action.toLowerCase().includes(q) ||
          sc.group.toLowerCase().includes(q),
      ),
    [q],
  );

  return (
    <Space direction="vertical" size={20} style={{ width: "100%", maxWidth: 1180 }}>
      {/* Hero header */}
      <Card
        style={{
          borderColor: "var(--color-primary)",
          background: "linear-gradient(135deg, #ECFEFF 0%, #FFFFFF 100%)",
        }}
      >
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <div>
            <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>
              Trung tâm hướng dẫn sử dụng VoiceLabel Studio
            </h1>
            <Typography.Text type="secondary">
              Tra cứu nhanh quy trình theo vai trò, cách dùng từng màn hình, quy tắc nghiệp vụ v3 và
              bảng phím tắt an toàn trên Windows.
            </Typography.Text>
          </div>

          <Space wrap size={8}>
            <a className="guide-pill" href="#workflow">1. Quy trình theo vai trò</a>
            <a className="guide-pill" href="#screens">2. Từng màn hình</a>
            <a className="guide-pill" href="#rules">3. Quy tắc Đỏ/Vàng/Xanh &amp; Nút Đúng</a>
            <a className="guide-pill" href="#shortcuts">4. Phím tắt</a>
            <a className="guide-pill" href="#faq">5. Hỏi đáp &amp; Lỗi thường gặp</a>
          </Space>

          <Input
            prefix={<SearchOutlined aria-hidden="true" />}
            placeholder="Tìm nhanh màn hình hoặc phím tắt (ví dụ: Ctrl+K, Reject, Export, VAD)..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ maxWidth: 480 }}
            allowClear
          />
        </Space>
      </Card>

      {/* Section 1: Role-based workflows */}
      <Card id="workflow" title="1. Bắt đầu nhanh theo vai trò" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          activeKey={activeRoleTab}
          onChange={setActiveRoleTab}
          items={ROLE_WORKFLOWS.map((wf) => ({
            key: wf.role,
            label: wf.title.split(" ")[0] + " " + (wf.role === "super_admin" ? "admin" : ""),
            children: (
              <Space direction="vertical" size={14} style={{ width: "100%" }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>{wf.title}</div>
                    <Typography.Text type="secondary">{wf.tagline}</Typography.Text>
                  </div>
                  <Button
                    type="primary"
                    icon={<ArrowRightOutlined />}
                    onClick={() => navigate(wf.startRoute)}
                  >
                    {wf.startLabel}
                  </Button>
                </div>
                <Steps
                  direction="vertical"
                  size="small"
                  current={-1}
                  items={wf.steps.map((s) => ({ title: s.title, description: s.description }))}
                />
              </Space>
            ),
          }))}
        />
      </Card>

      {/* Section 2: Screen-by-screen guides */}
      <Card
        id="screens"
        title={`2. Hướng dẫn từng màn hình (${filteredScreens.length})`}
        style={{ borderColor: "var(--color-border)" }}
      >
        <Row gutter={[12, 12]}>
          {filteredScreens.map((screen) => (
            <Col xs={24} md={12} key={screen.id}>
              <Card
                size="small"
                title={screen.title}
                extra={
                  <Button type="link" size="small" onClick={() => navigate(screen.route)}>
                    Mở màn hình <ArrowRightOutlined />
                  </Button>
                }
                style={{ borderColor: "var(--color-border)", height: "100%" }}
              >
                <Typography.Paragraph style={{ fontSize: 13, color: "var(--color-text-muted)", marginBottom: 8 }}>
                  {screen.summary}
                </Typography.Paragraph>
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, display: "grid", gap: 4 }}>
                  {screen.steps.map((st, idx) => (
                    <li key={idx}>{st}</li>
                  ))}
                </ol>
                {screen.warning && (
                  <Alert
                    style={{ marginTop: 10 }}
                    type="warning"
                    showIcon
                    message={screen.warning}
                  />
                )}
              </Card>
            </Col>
          ))}
        </Row>
      </Card>

      {/* Section 3: Core business rules (Priority colors, Button "Đúng", 7 states) */}
      <Card id="rules" title="3. Các quy tắc nghiệp vụ cốt lõi (chuẩn v3)" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={18} style={{ width: "100%" }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>
              A. Phân loại mức ưu tiên Đỏ / Vàng / Xanh &amp; Lấy mẫu duyệt
            </h3>
            <Row gutter={[12, 12]}>
              {PRIORITY_RULES.map((rule) => (
                <Col xs={24} md={8} key={rule.key}>
                  <div
                    style={{
                      padding: 12,
                      borderRadius: "var(--radius-md)",
                      background: rule.bg,
                      border: `1px solid ${rule.border}`,
                      height: "100%",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, marginBottom: 6 }}>
                      <span className={`priority-dot ${rule.dotClass}`} aria-hidden="true" />
                      <span>{rule.label}</span>
                    </div>
                    <div style={{ fontSize: 12.5, marginBottom: 6 }}>
                      <strong>Điều kiện:</strong> {rule.criteria}
                    </div>
                    <div style={{ fontSize: 12.5, color: "#334155" }}>
                      <strong>Cách xử lý:</strong> {rule.action}
                    </div>
                  </div>
                </Col>
              ))}
            </Row>
          </div>

          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>
              B. Ví dụ phân biệt nút <Tag color="success">Đúng</Tag> và <Tag color="error">Sai – đã sửa</Tag>
            </h3>
            <Alert
              type="info"
              showIcon
              message={
                <div style={{ fontSize: 13 }}>
                  <div>
                    <strong>Máy nghe (ASR):</strong> <code>anh đau từ ngày mười năm tháng ba phải không</code>
                  </div>
                  <div>
                    <strong>Gợi ý (LLM):</strong> <code>Anh đau từ ngày 15/3 phải không?</code>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    Vì ASR nghe nhầm <strong>&ldquo;năm&rdquo;</strong> thay vì <strong>&ldquo;lăm&rdquo;</strong> → phải bấm{" "}
                    <strong>Sai – đã sửa</strong> và chọn lỗi <em>Sai phụ âm l/n</em>. Ngược lại, nếu ASR đúng hết mọi từ
                    (chỉ thiếu dấu câu/viết hoa) thì bấm <strong>Đúng</strong> — hệ thống tự giữ dấu câu của LLM nếu LLM
                    chỉ sửa dấu câu/chữ hoa, còn nếu LLM có sửa từ thì giữ nguyên bản ASR gốc.
                  </div>
                </div>
              }
            />
          </div>

          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>
              C. Vòng đời 7 trạng thái của một đoạn
            </h3>
            <Space wrap size={[8, 8]}>
              {SEGMENT_STATES.map((st, idx) => (
                <Space key={st.name} size={6}>
                  <Tag color={st.color} style={{ padding: "4px 10px", fontSize: 12 }}>
                    <strong>{st.name}:</strong> {st.desc}
                  </Tag>
                  {idx < SEGMENT_STATES.length - 1 && idx < 3 && (
                    <ArrowRightOutlined aria-hidden="true" style={{ fontSize: 11, color: "#94A3B8" }} />
                  )}
                </Space>
              ))}
            </Space>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12.5, marginTop: 8, marginBottom: 0 }}>
              Tách, ghép hoặc tạo đoạn mới luôn đưa đoạn về trạng thái <strong>Đang sửa</strong> và hủy kết quả Đúng/Sai cũ.
              Tỉ lệ Reject &gt; <strong>20%</strong> trong mẫu sẽ tự động chuyển cả file sang duyệt 100%. Chỉ Admin mới mở khóa
              được đoạn <strong>Chấp nhận</strong> / <strong>Đã duyệt</strong>.
            </Typography.Paragraph>
          </div>
        </Space>
      </Card>

      {/* Section 4: Shortcuts table */}
      <Card
        id="shortcuts"
        title={`4. Bảng phím tắt (${filteredShortcuts.length})`}
        style={{ borderColor: "var(--color-border)" }}
      >
        <Alert
          style={{ marginBottom: 12 }}
          type="warning"
          showIcon
          message="Lưu ý Windows (Chrome / Edge + Unikey / EVKey): Trình duyệt chiếm tổ hợp Ctrl+Shift+N cho cửa sổ ẩn danh nên công cụ đặt Tạo đoạn là Ctrl+Alt+N. Nếu bộ gõ tiếng Việt nuốt phím Alt+số, hãy chuyển bộ gõ sang chế độ tiếng Anh khi thao tác nhanh."
        />
        <Table
          size="small"
          pagination={false}
          rowKey="keys"
          dataSource={filteredShortcuts}
          columns={[
            {
              title: "Phím tắt",
              dataIndex: "keys",
              key: "keys",
              width: 170,
              render: (v: string) => <kbd className="kbd-key">{v}</kbd>,
            },
            { title: "Nhóm", dataIndex: "group", key: "group", width: 200, render: (v: string) => <Tag>{v}</Tag> },
            { title: "Thao tác", dataIndex: "action", key: "action" },
            {
              title: "Lưu ý",
              dataIndex: "note",
              key: "note",
              render: (v?: string) => v ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>{v}</Typography.Text> : "—",
            },
          ]}
        />
      </Card>

      {/* Section 5: Accessible FAQ accordions (<details>/<summary>) */}
      <Card id="faq" title="5. Câu hỏi thường gặp &amp; Xử lý lỗi" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          {FAQ_ITEMS.map((item) => (
            <details key={item.question} className="disclosure-box">
              <summary>
                <Space size={8}>
                  <Tag color="cyan" style={{ marginInlineEnd: 0 }}>{item.tag}</Tag>
                  <span>{item.question}</span>
                </Space>
              </summary>
              <div className="disclosure-body">{item.answer}</div>
            </details>
          ))}
        </Space>
      </Card>
    </Space>
  );
}
