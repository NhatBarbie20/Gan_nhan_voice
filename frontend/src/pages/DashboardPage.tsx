import {
  ArrowRightOutlined,
  AudioOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Progress,
  Row,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { useNavigate } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { ERROR_TYPE_LABELS } from "../constants/labeling";
import { useAuth } from "../context/RolePreviewContext";

type ProjectStatsResponse = components["schemas"]["ProjectStatsResponse"];

const STEP_META: Record<string, { name: string; hint: string }> = {
  normalize: { name: "Chuẩn hóa", hint: "ffmpeg / ffprobe" },
  vad: { name: "Cắt đoạn (VAD)", hint: "Silero VAD CPU" },
  diarization: { name: "Diarization", hint: "Chưa tích hợp" },
  asr: { name: "ASR", hint: "Thinklabs STT v1" },
  llm: { name: "LLM", hint: "Chưa tích hợp" },
  classify: { name: "Phân loại", hint: "Đỏ / Vàng / Xanh" },
};

const FILE_STATUS_TAG: Record<string, { label: string; color: string }> = {
  pending: { label: "Đang xử lý", color: "processing" },
  todo: { label: "Sẵn sàng gán", color: "cyan" },
  done: { label: "Đã nộp", color: "success" },
  failed: { label: "Lỗi", color: "error" },
};

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "0s";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}p ${s}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}g ${remM}p`;
}

function formatMs(ms?: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const { activeProjectId: PROJECT_ID, role } = useAuth();
  const isAdmin = role === "super_admin" || role === "admin";

  const statsQuery = useQuery<ProjectStatsResponse>({
    queryKey: ["project-stats", PROJECT_ID],
    queryFn: () => apiFetch<ProjectStatsResponse>(`/projects/${PROJECT_ID}/stats`),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      const active =
        (data.files.by_status?.pending ?? 0) > 0 ||
        data.pipeline.some((s) => s.running + s.queued > 0);
      return active ? 3000 : false;
    },
    retry: 1,
  });

  const stats = statsQuery.data;
  const totalFiles = stats?.files.total ?? 0;
  const totalSegs = stats?.segments.total ?? 0;
  const asrCoveragePct =
    totalSegs > 0 ? Math.round(((stats?.segments.with_asr_text ?? 0) / totalSegs) * 100) : 0;
  const labelPct =
    totalSegs > 0 ? Math.round(((stats?.segments.labeled_count ?? 0) / totalSegs) * 100) : 0;
  const failedTotal = stats?.pipeline.reduce((sum, s) => sum + s.failed, 0) ?? 0;
  const latestReadyFile = stats?.recent_files.find((f) => f.segment_count > 0) ?? stats?.recent_files[0];

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div className="page-bar">
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
          {stats?.project_name ?? "Tổng quan"}
        </h1>
        <Space size={8} wrap>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => statsQuery.refetch()}
            loading={statsQuery.isFetching}
          >
            Làm mới
          </Button>
          {isAdmin && (
            <Button
              type={totalFiles === 0 ? "primary" : "default"}
              icon={<FolderOpenOutlined />}
              onClick={() => navigate("/files")}
            >
              {totalFiles === 0 ? "Thêm file đầu tiên" : "File & Giao việc"}
            </Button>
          )}
          {!isAdmin && (
            <Button
              icon={<AudioOutlined />}
              onClick={() => navigate("/queue")}
            >
              Việc của tôi
            </Button>
          )}
          {latestReadyFile && (
            <Button
              type="primary"
              icon={<AudioOutlined />}
              onClick={() => navigate(`/editor/${latestReadyFile.id}`)}
            >
              Gán nhãn ngay
            </Button>
          )}
        </Space>
      </div>

      {statsQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được API"
          description={(statsQuery.error as Error).message}
        />
      )}

      {/* 4 Crisp KPI Cards */}
      <Row gutter={[12, 12]}>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Tổng file
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
              {totalFiles}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatDuration(stats?.files.total_duration_s ?? 0)} · {stats?.files.audio_count ?? 0} audio,{" "}
              {stats?.files.video_count ?? 0} video
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Đoạn thoại
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
              {totalSegs}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Thoại {formatDuration(stats?.segments.total_speech_s ?? 0)} · TB{" "}
              {(stats?.segments.avg_duration_s ?? 0).toFixed(1)}s/đoạn
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Độ phủ ASR
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
              {asrCoveragePct}%
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {stats && stats.asr_eval.judged_count > 0
                ? `Đúng ${stats.asr_eval.accuracy_pct ?? 0}% (${stats.asr_eval.correct_count}/${stats.asr_eval.judged_count})`
                : "Chưa chấm Đúng/Sai"}
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Tiến độ gán nhãn
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
              {stats?.segments.labeled_count ?? 0}/{totalSegs} ({labelPct}%)
            </div>
            <Space size={4} style={{ marginTop: 2 }}>
              <Tag color="error" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Đỏ {stats?.segments.by_priority?.red ?? 0}
              </Tag>
              <Tag color="warning" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Vàng {stats?.segments.by_priority?.yellow ?? 0}
              </Tag>
              <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Xanh {stats?.segments.by_priority?.green ?? 0}
              </Tag>
            </Space>
          </Card>
        </Col>
      </Row>

      {/* Pipeline Status Strip */}
      <Card
        size="small"
        title="Tiến độ Pipeline"
        extra={
          isAdmin ? (
            <Button size="small" type="link" icon={<ArrowRightOutlined />} onClick={() => navigate("/files")}>
              Chi tiết
            </Button>
          ) : null
        }
        style={{ borderColor: "var(--color-border)" }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 8,
          }}
        >
          {(stats?.pipeline ?? []).map((step) => {
            const meta = STEP_META[step.step] ?? { name: step.step, hint: "" };
            const isErr = step.failed > 0;
            const isAllNotReady =
              totalFiles > 0 && step.not_ready > 0 && step.succeeded === 0 && step.failed === 0;
            const borderColor = isErr ? "var(--priority-red)" : "var(--color-border)";
            const bg = isErr ? "var(--priority-red-bg)" : isAllNotReady ? "#F8FAFC" : "var(--color-bg)";

            return (
              <button
                key={step.step}
                type="button"
                onClick={() => navigate(isAdmin ? "/files" : "/queue")}
                style={{
                  padding: "10px 10px",
                  borderRadius: "var(--radius-md)",
                  border: `1px solid ${borderColor}`,
                  background: bg,
                  textAlign: "center",
                  cursor: "pointer",
                  opacity: isAllNotReady ? 0.72 : 1,
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>{meta.name}</div>
                <div className="mono" style={{ fontSize: 12, marginTop: 3, fontWeight: 600 }}>
                  {isAllNotReady
                    ? "Chưa bật"
                    : `${step.succeeded}/${totalFiles}${step.skipped > 0 ? ` (+${step.skipped})` : ""}`}
                </div>
                <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 2 }}>
                  {step.failed > 0
                    ? `${step.failed} lỗi`
                    : step.running + step.queued > 0
                      ? `${step.running} chạy · ${step.queued} chờ`
                      : step.avg_duration_ms !== null && step.avg_duration_ms !== undefined
                        ? `TB ${formatMs(step.avg_duration_ms)}`
                        : meta.hint}
                </div>
              </button>
            );
          })}
        </div>
        {failedTotal > 0 && (
          <Alert
            style={{ marginTop: 10 }}
            type="error"
            showIcon
            message={`${failedTotal} bước pipeline đang lỗi.`}
          />
        )}
      </Card>

      {/* Bottom Row: Real recent files & real ASR error breakdown */}
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={13}>
          <Card
            size="small"
            title="File gần đây"
            style={{ borderColor: "var(--color-border)", height: "100%" }}
          >
            <Table
              size="small"
              loading={statsQuery.isLoading}
              pagination={false}
              rowKey="id"
              dataSource={stats?.recent_files ?? []}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="Chưa có file nào. Upload tại màn File & Pipeline."
                  />
                ),
              }}
              columns={[
                {
                  title: "Tên file",
                  dataIndex: "name",
                  key: "name",
                  render: (val: string) => <span className="mono">{val}</span>,
                },
                {
                  title: "Thời lượng",
                  dataIndex: "duration_s",
                  key: "duration_s",
                  align: "right",
                  render: (v?: number | null) => (v ? formatDuration(v) : "—"),
                },
                {
                  title: "Đoạn VAD",
                  dataIndex: "segment_count",
                  key: "segment_count",
                  align: "right",
                },
                {
                  title: "Trạng thái",
                  dataIndex: "status",
                  key: "status",
                  render: (status: string) => {
                    const tag = FILE_STATUS_TAG[status] ?? { label: status, color: "default" };
                    return <Tag color={tag.color}>{tag.label}</Tag>;
                  },
                },
                {
                  title: "",
                  key: "action",
                  align: "right",
                  render: (_, row) => (
                    <Button
                      size="small"
                      type="link"
                      icon={<AudioOutlined />}
                      onClick={() => navigate(`/editor/${row.id}`)}
                    >
                      Gán nhãn
                    </Button>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={11}>
          <Card
            size="small"
            title="Phân bố lỗi ASR (dữ liệu chấm thật)"
            extra={
              stats?.asr_eval.avg_wer !== null && stats?.asr_eval.avg_wer !== undefined ? (
                <Tag color="cyan">WER TB: {(stats.asr_eval.avg_wer * 100).toFixed(1)}%</Tag>
              ) : null
            }
            style={{ borderColor: "var(--color-border)", height: "100%" }}
          >
            {!stats || stats.asr_eval.judged_count === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="Chưa có đoạn nào được chấm Đúng/Sai. Mở Editor để chấm ASR và xem thống kê lỗi thật."
              />
            ) : stats.asr_eval.error_breakdown.length === 0 ? (
              <Alert
                type="success"
                showIcon
                message={`Đã chấm ${stats.asr_eval.judged_count} đoạn — chưa ghi nhận lỗi ASR nào.`}
              />
            ) : (
              <Space direction="vertical" size={12} style={{ width: "100%" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Tổng đã chấm: {stats.asr_eval.judged_count} đoạn ({stats.asr_eval.correct_count}{" "}
                  đúng · {stats.asr_eval.incorrect_count} sai)
                </Typography.Text>
                {stats.asr_eval.error_breakdown.map((err) => (
                  <div key={err.error_type}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                      <span>{ERROR_TYPE_LABELS[err.error_type] ?? err.error_type}</span>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {err.count} ({err.pct}%)
                      </span>
                    </div>
                    <Progress percent={err.pct} showInfo={false} strokeColor="#0891B2" />
                  </div>
                ))}
              </Space>
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
