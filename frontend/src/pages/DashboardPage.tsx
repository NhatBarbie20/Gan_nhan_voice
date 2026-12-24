import {
  ArrowRightOutlined,
  AudioOutlined,
  BookOutlined,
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
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Tổng quan dự án &amp; thống kê Pipeline
          </h1>
          <Typography.Text type="secondary">
            {stats ? `Số liệu thật từ DB · Project: ${stats.project_name} (${stats.project_id})` : "Đang tải số liệu thật từ Backend API..."}
          </Typography.Text>
        </div>
        <Space>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => statsQuery.refetch()}
            loading={statsQuery.isFetching}
          >
            Làm mới
          </Button>
          <Button icon={<BookOutlined />} onClick={() => navigate("/guide")}>
            Hướng dẫn
          </Button>
        </Space>
      </div>

      {statsQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được Backend API (:8000)"
          description={`Hãy chạy start-dev.bat để xem thống kê thật từ DB. Chi tiết: ${(statsQuery.error as Error).message}`}
        />
      )}

      {/* Live Quick Action Bar */}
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
              {totalFiles === 0 ? "Chưa có dữ liệu trong project" : "Trạng thái dữ liệu hiện tại"}
            </Typography.Text>
            <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              {totalFiles === 0
                ? "Tải lên file audio/video đầu tiên hoặc quét thư mục Drop-zone để chạy Silero VAD + Thinklabs STT v1."
                : `${totalFiles} file (${formatDuration(stats?.files.total_duration_s ?? 0)}) · ${totalSegs} đoạn VAD · ${stats?.segments.with_asr_text ?? 0} đoạn có transcript ASR${failedTotal > 0 ? ` · ${failedTotal} job lỗi` : ""}.`}
            </div>
          </div>
          <Space wrap size={8}>
            <Button
              type={totalFiles === 0 ? "primary" : "default"}
              icon={isAdmin ? <FolderOpenOutlined /> : <AudioOutlined />}
              onClick={() => navigate(isAdmin ? "/files" : "/queue")}
            >
              {isAdmin
                ? totalFiles === 0
                  ? "Upload file đầu tiên"
                  : "Quản lý File & Pipeline"
                : "Hàng đợi của tôi"}
            </Button>
            {latestReadyFile && (
              <Button
                type="primary"
                icon={<AudioOutlined />}
                onClick={() => navigate(`/editor/${latestReadyFile.id}`)}
              >
                Mở Editor ({latestReadyFile.name})
              </Button>
            )}
          </Space>
        </div>
      </Card>

      {/* 4 Real KPI Cards */}
      <Row gutter={[12, 12]}>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Tổng file &amp; Thời lượng
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
              {totalFiles} file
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
              Đoạn đã cắt (Silero VAD)
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
              {totalSegs} đoạn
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
              Độ phủ &amp; Độ chính xác ASR
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
              {asrCoveragePct}% phủ ASR
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {stats && stats.asr_eval.judged_count > 0
                ? `Đúng ${stats.asr_eval.accuracy_pct ?? 0}% (${stats.asr_eval.correct_count}/${stats.asr_eval.judged_count} đoạn đã chấm)`
                : "Chưa có đoạn nào được chấm Đúng/Sai"}
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card size="small" loading={statsQuery.isLoading} style={{ borderColor: "var(--color-border)" }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Tiến độ gán nhãn &amp; Phân loại
            </Typography.Text>
            <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
              {stats?.segments.labeled_count ?? 0} / {totalSegs} ({labelPct}%)
            </div>
            <Space size={6} style={{ marginTop: 2 }}>
              <Tag color="error" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Đỏ: {stats?.segments.by_priority?.red ?? 0}
              </Tag>
              <Tag color="warning" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Vàng: {stats?.segments.by_priority?.yellow ?? 0}
              </Tag>
              <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                Xanh: {stats?.segments.by_priority?.green ?? 0}
              </Tag>
            </Space>
          </Card>
        </Col>
      </Row>

      {/* Real 6-Step Pipeline Board */}
      <Card
        size="small"
        title={`Tiến độ Pipeline thực tế · ${totalFiles} file`}
        extra={
          <Button size="small" type="link" icon={<ArrowRightOutlined />} onClick={() => navigate("/files")}>
            Xem chi tiết
          </Button>
        }
        style={{ borderColor: "var(--color-border)" }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 10,
          }}
        >
          {(stats?.pipeline ?? []).map((step) => {
            const meta = STEP_META[step.step] ?? { name: step.step, hint: "" };
            const isErr = step.failed > 0;
            const isAllNotReady =
              totalFiles > 0 && step.not_ready > 0 && step.succeeded === 0 && step.failed === 0;
            const borderColor = isErr
              ? "var(--priority-red)"
              : isAllNotReady
                ? "#F59E0B"
                : "var(--color-border)";
            const bg = isErr
              ? "var(--priority-red-bg)"
              : isAllNotReady
                ? "#FFFBEB"
                : "var(--color-bg)";

            return (
              <button
                key={step.step}
                type="button"
                onClick={() => navigate("/files")}
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--radius-md)",
                  border: `1px solid ${borderColor}`,
                  background: bg,
                  textAlign: "center",
                  cursor: "pointer",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>{meta.name}</div>
                <div className="mono" style={{ fontSize: 12, marginTop: 4, fontWeight: 600 }}>
                  {isAllNotReady
                    ? "Not ready"
                    : `${step.succeeded}/${totalFiles}${step.skipped > 0 ? ` (+${step.skipped} bỏ qua)` : ""}`}
                </div>
                <div style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 2 }}>
                  {step.failed > 0
                    ? `${step.failed} lỗi`
                    : step.running + step.queued > 0
                      ? `${step.running} đang chạy · ${step.queued} chờ`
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
            style={{ marginTop: 12 }}
            type="error"
            showIcon
            message={`Có ${failedTotal} job đang báo lỗi. Bấm vào ô Pipeline ở trên để mở màn File & Pipeline và chạy lại.`}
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
                      Editor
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
