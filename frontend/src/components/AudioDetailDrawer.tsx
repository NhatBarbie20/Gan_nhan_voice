import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Popconfirm,
  Space,
  Steps,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useRolePreview } from "../context/RolePreviewContext";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";

export type AudioFileDetail = components["schemas"]["AudioFileDetail"];
export type PipelineJobStatus = components["schemas"]["PipelineJobStatus"];

interface SegmentItem {
  id: string;
  seg_index?: number;
  channel: number;
  speaker_local?: string | null;
  vad_start_ms: number;
  vad_end_ms: number;
  start_ms: number;
  end_ms: number;
  status: string;
  priority: string;
  asr_text?: string | null;
  model_version?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  assignee_email?: string | null;
}

const STEP_LABELS: Record<string, string> = {
  normalize: "1. Chuẩn hóa audio / tách tiếng (ffmpeg)",
  vad: "2. Cắt đoạn thoại (Silero VAD CPU)",
  diarization: "3. Phân tách người nói (Diarization)",
  asr: "4. Chép lời ASR (Thinklabs STT v1)",
  llm: "5. Hậu xử lý LLM & dạng đọc",
  classify: "6. Phân loại Đỏ / Vàng / Xanh",
};

const NOT_READY_NOTES: Record<string, string> = {
  diarization: "Chưa tích hợp model Diarization (pyannote offline). Tạm gán SPK_1.",
  llm: "Chưa tích hợp endpoint LLM hậu xử lý (không chạy mockup).",
  vad: "Thiếu file model models/vad/silero_vad.onnx hoặc file WAV 16 kHz.",
  asr: "Chưa cấu hình VOICE_API_KEY trong file .env.",
};

const SOURCE_LABELS: Record<string, string> = {
  upload: "Upload lẻ",
  dropzone: "Drop-zone",
  minio_sync: "MinIO Sync",
  minio_webhook: "MinIO Webhook",
};

const ARTIFACT_TAG_COLOR: Record<string, string> = {
  original: "default",
  archival_audio: "purple",
  wav_16k: "cyan",
  peaks: "geekblue",
};

function formatDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatMsRange(startMs: number, endMs: number): string {
  const fmt = (ms: number) => {
    const s = ms / 1000;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
  };
  return `${fmt(startMs)} – ${fmt(endMs)}`;
}

function stepStatusIcon(state: string) {
  switch (state) {
    case "succeeded":
      return <CheckCircleOutlined style={{ color: "#16A34A" }} />;
    case "running":
      return <LoadingOutlined style={{ color: "#0891B2" }} />;
    case "failed":
      return <CloseCircleOutlined style={{ color: "#DC2626" }} />;
    case "not_ready":
      return <PauseCircleOutlined style={{ color: "#B45309" }} />;
    case "skipped":
      return <MinusCircleOutlined style={{ color: "#64748B" }} />;
    default:
      return <ClockCircleOutlined style={{ color: "#94A3B8" }} />;
  }
}

function stepToAntdStatus(state: string): "wait" | "process" | "finish" | "error" {
  if (state === "succeeded" || state === "skipped") return "finish";
  if (state === "running") return "process";
  if (state === "failed") return "error";
  return "wait";
}

function stepTagColor(state: string): string {
  if (state === "succeeded") return "success";
  if (state === "running") return "processing";
  if (state === "failed") return "error";
  if (state === "not_ready") return "warning";
  return "default";
}

interface AudioDetailDrawerProps {
  audio: AudioFileDetail | null;
  open: boolean;
  onClose: () => void;
  onRerunStep: (audioId: string, step: string) => void;
  rerunningStep?: string | null;
  onDelete?: (audioId: string) => void;
  deletingId?: string | null;
}

export function AudioDetailDrawer({
  audio,
  open,
  onClose,
  onRerunStep,
  rerunningStep,
  onDelete,
  deletingId,
}: AudioDetailDrawerProps) {
  const { notify } = useRolePreview();

  const segmentsQuery = useQuery<SegmentItem[]>({
    queryKey: ["audio-segments", audio?.id],
    queryFn: () => apiFetch<SegmentItem[]>(`/audio/${audio!.id}/segments`),
    enabled: Boolean(open && audio && (audio.segment_count ?? 0) > 0),
  });

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify("success", `Đã sao chép ${label}`);
    } catch {
      notify("warning", "Trình duyệt không cho phép sao chép tự động.");
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={620}
      title={
        audio ? (
          <Space wrap size={8}>
            <span className="mono">{audio.name}</span>
            <Tag color={audio.media_kind === "video" ? "purple" : "cyan"}>
              {audio.media_kind === "video" ? "Video · Extract-only" : "Audio"}
            </Tag>
            <Tag>{SOURCE_LABELS[audio.source] ?? audio.source}</Tag>
          </Space>
        ) : (
          "Chi tiết file"
        )
      }
      extra={
        audio && onDelete ? (
          <Popconfirm
            title={`Xóa file "${audio.name}"?`}
            description="Xóa bản ghi DB, các đoạn VAD/transcript và artifact chuẩn hóa. File gốc trong Drop-zone / MinIO incoming được giữ nguyên."
            okText="Xóa"
            cancelText="Hủy"
            okButtonProps={{ danger: true, loading: deletingId === audio.id }}
            onConfirm={() => onDelete(audio.id)}
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deletingId === audio.id}
            >
              Xóa file
            </Button>
          </Popconfirm>
        ) : null
      }
    >
      {audio && (
        <Space direction="vertical" size={18} style={{ width: "100%" }}>
          {audio.media_kind === "video" && (
            <Alert
              type="info"
              showIcon
              message="Chế độ Video Extract-only: dùng ffmpeg -vn tách audio gốc lossless (FLAC cho TTS) + WAV 16 kHz (VAD/ASR) + peaks, không copy nhân đôi file video nặng sang bucket audio."
            />
          )}

          {/* Section 1: Technical metadata */}
          <div>
            <Typography.Title level={5} style={{ marginTop: 0, marginBottom: 8 }}>
              Thông số kỹ thuật &amp; Định danh
            </Typography.Title>
            <Descriptions size="small" bordered column={2}>
              <Descriptions.Item label="Audio ID" span={2}>
                <Space>
                  <span className="mono">{audio.id}</span>
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    onClick={() => copyText(audio.id, "Audio ID")}
                    aria-label="Sao chép Audio ID"
                  />
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="Thời lượng">
                {audio.duration_s ? `${audio.duration_s.toFixed(2)} giây` : "Đang đo..."}
              </Descriptions.Item>
              <Descriptions.Item label="Sample rate">
                {audio.sample_rate ? `${audio.sample_rate} Hz` : "—"}
              </Descriptions.Item>
              <Descriptions.Item label="Số kênh">
                {audio.channels === 2 ? "2 (Stereo — tách kênh)" : `${audio.channels} (Mono)`}
              </Descriptions.Item>
              <Descriptions.Item label="Codec">{audio.codec ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="Số đoạn VAD">
                <Tag color="cyan">{audio.segment_count ?? 0} đoạn</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="SHA-256">
                <span className="mono" style={{ fontSize: 11 }}>
                  {audio.content_hash ? `${audio.content_hash.slice(0, 16)}…` : "—"}
                </span>
              </Descriptions.Item>
            </Descriptions>
          </div>

          {/* Section 2: Saved artifacts */}
          <div>
            <Typography.Title level={5} style={{ marginTop: 0, marginBottom: 8 }}>
              Các file đã lưu ({audio.artifacts.length})
            </Typography.Title>
            <Table
              size="small"
              pagination={false}
              rowKey={(r) => `${r.kind}-${r.uri}`}
              dataSource={audio.artifacts}
              columns={[
                {
                  title: "Loại",
                  dataIndex: "label",
                  key: "label",
                  render: (val: string, row) => (
                    <Tag color={ARTIFACT_TAG_COLOR[row.kind] ?? "default"}>{val}</Tag>
                  ),
                },
                {
                  title: "Đường dẫn (URI)",
                  dataIndex: "uri",
                  key: "uri",
                  render: (uri: string) => (
                    <Space size={4} style={{ maxWidth: 280 }}>
                      <Typography.Text
                        className="mono"
                        ellipsis={{ tooltip: uri }}
                        style={{ fontSize: 11, maxWidth: 235 }}
                      >
                        {uri}
                      </Typography.Text>
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => copyText(uri, "URI")}
                        aria-label={`Sao chép ${uri}`}
                      />
                    </Space>
                  ),
                },
              ]}
            />
          </div>

          {/* Section 3: 6-step Pipeline */}
          <div>
            <Typography.Title level={5} style={{ marginTop: 0, marginBottom: 10 }}>
              Tiến trình 6 bước Pipeline
            </Typography.Title>
            <Steps
              direction="vertical"
              size="small"
              items={audio.jobs.map((job: PipelineJobStatus) => ({
                title: (
                  <Space wrap size={8}>
                    <span>{STEP_LABELS[job.step] ?? job.step}</span>
                    <Tag color={stepTagColor(job.state)}>
                      {job.state === "not_ready" ? "Not ready" : job.state}
                    </Tag>
                    <span className="mono" style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                      {job.state === "not_ready" ? "" : formatDuration(job.duration_ms)}
                    </span>
                  </Space>
                ),
                status: stepToAntdStatus(job.state),
                icon: stepStatusIcon(job.state),
                description: (
                  <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 4 }}>
                    {job.state === "not_ready" && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {NOT_READY_NOTES[job.step] ?? "Bước này chưa được triển khai (không chạy mockup)."}
                      </Typography.Text>
                    )}
                    {job.state === "skipped" && job.step === "diarization" && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        Bỏ qua vì file stereo 2 kênh (mỗi kênh là 1 speaker theo chuẩn v3).
                      </Typography.Text>
                    )}
                    {job.error && (
                      <Alert type="error" message={job.error} style={{ fontSize: 12 }} />
                    )}
                    {job.state !== "not_ready" && (
                      <Tooltip
                        title={
                          job.step === "vad"
                            ? "Lưu ý v3: Backend tự động chặn HTTP 409 nếu file đã có bản sửa của người gán nhãn."
                            : "Chạy lại bước này và các bước phía sau."
                        }
                      >
                        <Button
                          size="small"
                          icon={<ReloadOutlined />}
                          loading={rerunningStep === `${audio.id}:${job.step}`}
                          onClick={() => onRerunStep(audio.id, job.step)}
                        >
                          Chạy lại từ bước này
                        </Button>
                      </Tooltip>
                    )}
                  </Space>
                ),
              }))}
            />
          </div>

          {/* Section 4: Real Silero VAD Segments + Thinklabs STT Transcripts */}
          <div>
            <Typography.Title level={5} style={{ marginTop: 0, marginBottom: 8 }}>
              Đoạn đã cắt (Silero VAD) &amp; Transcript ASR ({audio.segment_count ?? 0})
            </Typography.Title>
            <Table
              size="small"
              loading={segmentsQuery.isLoading}
              rowKey="id"
              pagination={{ pageSize: 6 }}
              dataSource={segmentsQuery.data ?? []}
              locale={{
                emptyText: "Chưa có đoạn thoại nào (đợi bước VAD & ASR hoàn tất).",
              }}
              columns={[
                {
                  title: "Mốc & Speaker",
                  key: "meta",
                  width: 150,
                  render: (_, row, idx) => (
                    <div>
                      <div className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                        #{row.seg_index || idx + 1} · {formatMsRange(row.start_ms, row.end_ms)}
                      </div>
                      <Space size={4} style={{ marginTop: 2 }}>
                        <span className={`priority-dot priority-dot--${row.priority}`} aria-hidden="true" />
                        <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                          {row.speaker_local ?? `ch${row.channel}`}
                        </span>
                      </Space>
                    </div>
                  ),
                },
                {
                  title: "Phụ trách",
                  key: "assignee",
                  width: 110,
                  render: (_, row) => {
                    if (!row.assignee_id) {
                      return (
                        <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                          Chưa giao
                        </Typography.Text>
                      );
                    }
                    const palette = getAnnotatorColor(row.assignee_id);
                    return (
                      <Tooltip title={`${row.assignee_name} (${row.assignee_email ?? ""})`}>
                        <span
                          className="seg-legend-chip"
                          style={{
                            background: palette.bg,
                            borderColor: palette.border,
                            color: palette.text,
                          }}
                        >
                          <span
                            className="annotator-dot"
                            style={{ background: palette.dot }}
                            aria-hidden="true"
                          />
                          <span>{shortDisplayName(row.assignee_name, row.assignee_email)}</span>
                        </span>
                      </Tooltip>
                    );
                  },
                },
                {
                  title: "Transcript ASR thật (Thinklabs STT v1)",
                  dataIndex: "asr_text",
                  key: "asr_text",
                  render: (text?: string | null) =>
                    text ? (
                      <span style={{ fontSize: 12.5 }}>{text}</span>
                    ) : (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        (Chưa có transcript ASR)
                      </Typography.Text>
                    ),
                },
              ]}
            />
          </div>
        </Space>
      )}
    </Drawer>
  );
}
