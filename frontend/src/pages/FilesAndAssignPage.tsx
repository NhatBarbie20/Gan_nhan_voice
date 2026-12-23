import {
  AudioOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  DeleteOutlined,
  EyeOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Input,
  Popconfirm,
  Row,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from "antd";
import type { UploadProps } from "antd";
import { useMemo, useState, type Key } from "react";
import { useNavigate } from "react-router-dom";

import { apiFetch, apiUploadFormData } from "../api/client";
import type { components } from "../api/schema";
import { AudioDetailDrawer, type AudioFileDetail } from "../components/AudioDetailDrawer";
import { useRolePreview } from "../context/RolePreviewContext";

type IngestSyncResponse = components["schemas"]["IngestSyncResponse"];
type IngestItemPreview = components["schemas"]["IngestItemPreview"];
type DeleteAudioResponse = components["schemas"]["DeleteAudioResponse"];
type BatchDeleteAudioResponse = components["schemas"]["BatchDeleteAudioResponse"];

interface SyncLogEntry {
  key: string;
  at: string;
  mode: "dropzone" | "minio";
  dryRun: boolean;
  response: IngestSyncResponse;
}

const PROJECT_ID = "proj_01";
const ACCEPTED_EXTENSIONS =
  ".wav,.mp3,.m4a,.flac,.ogg,.opus,.aac,.wma,.amr,.aiff,.mp4,.mov,.mkv,.webm,.avi,.m4v,.ts,.3gp,.json,.ctm,.srt";

const STEP_SHORT: Record<string, string> = {
  normalize: "Chuẩn hóa",
  vad: "VAD",
  diarization: "Diar",
  asr: "ASR",
  llm: "LLM",
  classify: "Màu",
};

const SOURCE_LABELS: Record<string, { label: string; color: string }> = {
  upload: { label: "Upload lẻ", color: "blue" },
  dropzone: { label: "Drop-zone", color: "geekblue" },
  minio_sync: { label: "MinIO Sync", color: "purple" },
  minio_webhook: { label: "Webhook", color: "cyan" },
};

function renderStepPill(step: string, state: string, error?: string | null) {
  let color = "#94A3B8";
  let bg = "#F8FAFC";
  let icon = <ClockCircleOutlined />;

  if (state === "succeeded") {
    color = "#15803D";
    bg = "#DCFCE7";
    icon = <CheckCircleOutlined />;
  } else if (state === "running") {
    color = "#0369A1";
    bg = "#E0F2FE";
    icon = <LoadingOutlined />;
  } else if (state === "failed") {
    color = "#B91C1C";
    bg = "#FEE2E2";
    icon = <CloseCircleOutlined />;
  } else if (state === "not_ready") {
    color = "#B45309";
    bg = "#FEF3C7";
    icon = <PauseCircleOutlined />;
  } else if (state === "skipped") {
    color = "#475569";
    bg = "#F1F5F9";
    icon = <MinusCircleOutlined />;
  }

  const labelText =
    state === "not_ready" ? `${STEP_SHORT[step] ?? step}: Not ready` : `${STEP_SHORT[step] ?? step}: ${state}${error ? ` — ${error}` : ""}`;

  return (
    <Tooltip key={step} title={labelText}>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          padding: "2px 6px",
          borderRadius: 999,
          fontSize: 11,
          fontWeight: 600,
          color,
          background: bg,
          border: `1px solid ${color}33`,
          whiteSpace: "nowrap",
        }}
      >
        {icon}
        {STEP_SHORT[step] ?? step}
      </span>
    </Tooltip>
  );
}

function renderPreviewActionTag(action: IngestItemPreview["action"]) {
  if (action === "queued") return <Tag color="success">Đã thêm</Tag>;
  if (action === "would_queue") return <Tag color="processing">Sẽ thêm mới</Tag>;
  if (action === "duplicate") return <Tag color="warning">Trùng lặp</Tag>;
  return <Tag>Bỏ qua</Tag>;
}

export default function FilesAndAssignPage() {
  const { notify } = useRolePreview();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [consentOk, setConsentOk] = useState(true);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [dropzoneSubdir, setDropzoneSubdir] = useState("");
  const [minioPrefix, setMinioPrefix] = useState("");
  const [previewResponse, setPreviewResponse] = useState<IngestSyncResponse | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>([]);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "failed" | "todo">("all");
  const [detailAudioId, setDetailAudioId] = useState<string | null>(null);
  const [rerunningStep, setRerunningStep] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [liveSelectedKeys, setLiveSelectedKeys] = useState<Key[]>([]);

  const audioQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["project-audio", PROJECT_ID],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/projects/${PROJECT_ID}/audio`),
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      const hasActive = rows.some(
        (r) =>
          r.status === "pending" ||
          r.jobs.some((j) => j.state === "running" || j.state === "queued"),
      );
      return hasActive ? 2000 : false;
    },
    retry: 1,
  });

  const allFiles = audioQuery.data ?? [];
  const activeCount = allFiles.filter((f) => f.status === "pending").length;
  const failedCount = allFiles.filter((f) => f.status === "failed").length;
  const readyFiles = allFiles.filter((f) => f.status === "todo");

  const filteredFiles = useMemo(() => {
    if (statusFilter === "all") return allFiles;
    return allFiles.filter((f) => f.status === statusFilter);
  }, [allFiles, statusFilter]);

  const detailAudio = useMemo(
    () => allFiles.find((f) => f.id === detailAudioId) ?? null,
    [allFiles, detailAudioId],
  );

  const dropzoneMutation = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<IngestSyncResponse>(`/projects/${PROJECT_ID}/ingest/dropzone:sync`, {
        method: "POST",
        body: JSON.stringify({ subdir: dropzoneSubdir, dry_run: dryRun, consent_ok: consentOk }),
      }),
    onSuccess: (res, dryRun) => {
      setPreviewResponse(res);
      setSyncLogs((prev) => [
        {
          key: `dz-${Date.now()}`,
          at: new Date().toLocaleTimeString("vi-VN"),
          mode: "dropzone",
          dryRun,
          response: res,
        },
        ...prev,
      ]);
      if (dryRun) {
        notify("info", `Xem trước Drop-zone: quét ${res.scanned} file → ${res.queued} sẽ thêm, ${res.skipped_duplicate} trùng.`);
      } else {
        notify("success", `Đã quét Drop-zone: xếp hàng ${res.queued} file mới, bỏ qua ${res.skipped_duplicate} trùng.`);
        queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
      }
    },
    onError: (err: Error) => notify("error", `Lỗi quét Drop-zone: ${err.message}`),
  });

  const minioMutation = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<IngestSyncResponse>(`/projects/${PROJECT_ID}/ingest/minio:sync`, {
        method: "POST",
        body: JSON.stringify({ prefix: minioPrefix, dry_run: dryRun, consent_ok: consentOk }),
      }),
    onSuccess: (res, dryRun) => {
      setPreviewResponse(res);
      setSyncLogs((prev) => [
        {
          key: `mc-${Date.now()}`,
          at: new Date().toLocaleTimeString("vi-VN"),
          mode: "minio",
          dryRun,
          response: res,
        },
        ...prev,
      ]);
      if (dryRun) {
        notify("info", `Xem trước MinIO: quét ${res.scanned} object → ${res.queued} sẽ thêm.`);
      } else {
        notify("success", `Đã sync MinIO: xếp hàng ${res.queued} file mới.`);
        queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
      }
    },
    onError: (err: Error) => notify("error", `Lỗi sync MinIO: ${err.message}`),
  });

  const handleCustomUpload: UploadProps["customRequest"] = async (options) => {
    const file = options.file as File;
    setUploadingFiles((prev) => [...prev, file.name]);
    const formData = new FormData();
    formData.append("file", file);
    formData.append("consent_ok", String(consentOk));
    try {
      const created = await apiUploadFormData<AudioFileDetail>(
        `/projects/${PROJECT_ID}/audio`,
        formData,
      );
      notify(
        "success",
        `Đã tải "${created.name}" (${created.media_kind === "video" ? "Video extract-only" : "Audio"}) và xếp hàng xử lý.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
      options.onSuccess?.(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload thất bại";
      notify("error", `Không thể tải "${file.name}": ${msg}`);
      options.onError?.(err instanceof Error ? err : new Error(msg));
    } finally {
      setUploadingFiles((prev) => prev.filter((name) => name !== file.name));
    }
  };

  const handleRerunStep = async (audioId: string, step: string) => {
    setRerunningStep(`${audioId}:${step}`);
    try {
      await apiFetch<AudioFileDetail>(`/audio/${audioId}/pipeline:rerun?step=${step}`, {
        method: "POST",
      });
      notify("info", `Đã xếp hàng chạy lại từ bước "${STEP_SHORT[step] ?? step}".`);
      await queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Không thể chạy lại";
      notify("error", msg);
    } finally {
      setRerunningStep(null);
    }
  };

  const deleteAudioMutation = useMutation({
    mutationFn: (audioId: string) =>
      apiFetch<DeleteAudioResponse>(`/audio/${audioId}`, { method: "DELETE" }),
    onMutate: (audioId) => setDeletingId(audioId),
    onSuccess: async (res) => {
      setLiveSelectedKeys((prev) => prev.filter((k) => k !== res.id));
      if (detailAudioId === res.id) setDetailAudioId(null);
      await queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
      await queryClient.invalidateQueries({ queryKey: ["project-stats", PROJECT_ID] });
      notify("success", `Đã xóa file "${res.name}".`);
    },
    onError: (err: Error) => notify("error", `Không thể xóa file: ${err.message}`),
    onSettled: () => setDeletingId(null),
  });

  const batchDeleteMutation = useMutation({
    mutationFn: (audioIds: string[]) =>
      apiFetch<BatchDeleteAudioResponse>(`/projects/${PROJECT_ID}/audio:batch-delete`, {
        method: "POST",
        body: JSON.stringify({ audio_ids: audioIds }),
      }),
    onSuccess: async (res) => {
      const deletedSet = new Set(res.deleted_ids ?? []);
      setLiveSelectedKeys((prev) => prev.filter((k) => !deletedSet.has(String(k))));
      if (detailAudioId && deletedSet.has(detailAudioId)) setDetailAudioId(null);
      await queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
      await queryClient.invalidateQueries({ queryKey: ["project-stats", PROJECT_ID] });
      notify("success", `Đã xóa ${res.deleted_count} file đã chọn.`);
    },
    onError: (err: Error) => notify("error", `Lỗi xóa hàng loạt: ${err.message}`),
  });

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Trung tâm Nhập dữ liệu &amp; Pipeline
          </h1>
          <Typography.Text type="secondary">
            Theo dõi trực tiếp file đang xử lý, các file đã lưu (original / FLAC / 16 kHz / peaks) và tiến trình 6 bước
          </Typography.Text>
        </div>
        <Space>
          <Badge status={activeCount > 0 ? "processing" : "success"} text={activeCount > 0 ? `${activeCount} đang xử lý (tự cập nhật 2s)` : "Sẵn sàng"} />
          <Button icon={<ReloadOutlined />} onClick={() => audioQuery.refetch()} loading={audioQuery.isFetching}>
            Làm mới
          </Button>
        </Space>
      </div>

      {audioQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được Backend API (:8000)"
          description={`Hãy chạy start-dev.bat (hoặc uvicorn voice_api.main:app --port 8000) để dùng upload thật, Drop-zone sync và theo dõi 6 bước pipeline. Chi tiết: ${(audioQuery.error as Error).message}`}
        />
      )}

      {/* Unified Top Ingest Card (3 tabs) */}
      <Card
        size="small"
        title={`Đưa dữ liệu vào · ${PROJECT_ID} (Hội thoại khám bệnh)`}
        extra={
          <Space size={8}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Đã có đồng ý (consent):
            </Typography.Text>
            <Switch size="small" checked={consentOk} onChange={setConsentOk} aria-label="Đánh dấu file đã có sự đồng ý" />
          </Space>
        }
        style={{ borderColor: "var(--color-border)" }}
      >
        <Tabs
          items={[
            {
              key: "upload",
              label: (
                <span>
                  <InboxOutlined aria-hidden="true" /> Upload file lẻ
                </span>
              ),
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <Upload.Dragger
                    multiple
                    showUploadList={false}
                    accept={ACCEPTED_EXTENSIONS}
                    customRequest={handleCustomUpload}
                    disabled={audioQuery.isError}
                  >
                    <p className="ant-upload-drag-icon">
                      <InboxOutlined aria-hidden="true" style={{ color: "var(--color-primary)" }} />
                    </p>
                    <p className="ant-upload-text">
                      Kéo thả Audio (WAV, MP3, M4A, FLAC, OGG, OPUS, AAC...) hoặc Video (MP4, MOV, MKV, WEBM...)
                    </p>
                    <p className="ant-upload-hint">
                      Video tự động chạy Extract-only (ffmpeg -vn): tách audio lossless FLAC (TTS) + WAV 16 kHz (ASR) + peaks. File xuất hiện ngay ở bảng Live bên dưới.
                    </p>
                  </Upload.Dragger>
                  {uploadingFiles.length > 0 && (
                    <Alert
                      type="info"
                      showIcon
                      icon={<LoadingOutlined />}
                      message={`Đang tải ${uploadingFiles.length} file: ${uploadingFiles.join(", ")}`}
                    />
                  )}
                </Space>
              ),
            },
            {
              key: "dropzone",
              label: (
                <span>
                  <FolderOpenOutlined aria-hidden="true" /> Drop-zone (Server)
                </span>
              ),
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <Typography.Paragraph style={{ marginBottom: 0, fontSize: 13 }}>
                    Copy/rsync dữ liệu vào thư mục <code className="mono">./data/incoming/{PROJECT_ID}/</code>{" "}
                    (trên server: <code className="mono">/srv/voicelabel/incoming/{PROJECT_ID}/</code>).
                  </Typography.Paragraph>
                  <Space wrap>
                    <Input
                      placeholder="Thư mục con tùy chọn (vd: dot_01)"
                      value={dropzoneSubdir}
                      onChange={(e) => setDropzoneSubdir(e.target.value)}
                      style={{ width: 260 }}
                    />
                    <Button
                      icon={<EyeOutlined />}
                      loading={dropzoneMutation.isPending}
                      onClick={() => dropzoneMutation.mutate(true)}
                    >
                      Xem trước (Dry-run)
                    </Button>
                    <Button
                      type="primary"
                      icon={<SyncOutlined />}
                      loading={dropzoneMutation.isPending}
                      onClick={() => dropzoneMutation.mutate(false)}
                    >
                      Quét &amp; Đưa vào xử lý
                    </Button>
                  </Space>
                </Space>
              ),
            },
            {
              key: "minio",
              label: (
                <span>
                  <CloudServerOutlined aria-hidden="true" /> MinIO Bucket (incoming/)
                </span>
              ),
              children: (
                <Space direction="vertical" size={10} style={{ width: "100%" }}>
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: "8px 12px",
                      background: "#F8FAFC",
                      border: "1px solid var(--color-border)",
                      borderRadius: "var(--radius-sm)",
                      fontSize: 12,
                      overflowX: "auto",
                    }}
                  >
                    {`mc mirror /duong_dan_data local/incoming/${PROJECT_ID}/`}
                  </pre>
                  <Space wrap>
                    <Input
                      placeholder="Prefix tùy chọn (vd: batch_01/)"
                      value={minioPrefix}
                      onChange={(e) => setMinioPrefix(e.target.value)}
                      style={{ width: 240 }}
                    />
                    <Button
                      icon={<EyeOutlined />}
                      loading={minioMutation.isPending}
                      onClick={() => minioMutation.mutate(true)}
                    >
                      Xem trước (Dry-run)
                    </Button>
                    <Button
                      type="primary"
                      icon={<SyncOutlined />}
                      loading={minioMutation.isPending}
                      onClick={() => minioMutation.mutate(false)}
                    >
                      Sync từ MinIO
                    </Button>
                    <Tag color="cyan">Webhook: /api/v1/webhooks/minio</Tag>
                  </Space>
                </Space>
              ),
            },
          ]}
        />

        {/* Inline Dry-run / Last scan file-by-file breakdown */}
        {previewResponse && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
              <Space wrap size={6}>
                <Typography.Text strong style={{ fontSize: 12 }}>
                  Kết quả quét gần nhất ({previewResponse.source}):
                </Typography.Text>
                <Tag>Quét: {previewResponse.scanned}</Tag>
                <Tag color="success">Thêm/Sẽ thêm: {previewResponse.queued}</Tag>
                <Tag color="warning">Trùng: {previewResponse.skipped_duplicate}</Tag>
                <Tag>Bỏ qua: {previewResponse.skipped_unsupported}</Tag>
              </Space>
              <Button size="small" type="link" onClick={() => setPreviewResponse(null)}>
                Ẩn bảng quét
              </Button>
            </div>
            {(previewResponse.items?.length ?? 0) > 0 && (
              <Table
                size="small"
                pagination={{ pageSize: 5 }}
                rowKey={(r) => `${r.source_key}-${r.action}`}
                dataSource={previewResponse.items}
                columns={[
                  { title: "Tên file", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                  {
                    title: "Loại",
                    dataIndex: "media_kind",
                    key: "media_kind",
                    render: (v: string) => <Tag color={v === "video" ? "purple" : v === "audio" ? "cyan" : "default"}>{v}</Tag>,
                  },
                  { title: "Kết quả", dataIndex: "action", key: "action", render: renderPreviewActionTag },
                  { title: "Chi tiết", dataIndex: "reason", key: "reason" },
                ]}
              />
            )}
          </div>
        )}
      </Card>

      {/* Unified Bottom Center Card (3 tabs) */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "live",
              label: `Theo dõi xử lý & Pipeline (${allFiles.length})`,
              children: (
                <Space direction="vertical" size={12} style={{ width: "100%" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <Segmented
                      size="small"
                      value={statusFilter}
                      onChange={(v) => setStatusFilter(v as typeof statusFilter)}
                      options={[
                        { label: `Tất cả (${allFiles.length})`, value: "all" },
                        { label: `Đang xử lý (${activeCount})`, value: "pending" },
                        { label: `Có lỗi (${failedCount})`, value: "failed" },
                        { label: `Sẵn sàng giao (${readyFiles.length})`, value: "todo" },
                      ]}
                    />
                    {liveSelectedKeys.length > 0 && (
                      <Popconfirm
                        title={`Xóa ${liveSelectedKeys.length} file đã chọn?`}
                        description="Xóa bản ghi DB, đoạn VAD/transcript và artifact chuẩn hóa. File gốc trong Drop-zone / MinIO incoming được giữ nguyên."
                        okText="Xóa"
                        cancelText="Hủy"
                        okButtonProps={{ danger: true, loading: batchDeleteMutation.isPending }}
                        onConfirm={() =>
                          batchDeleteMutation.mutate(liveSelectedKeys.map((k) => String(k)))
                        }
                      >
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          loading={batchDeleteMutation.isPending}
                        >
                          Xóa đã chọn ({liveSelectedKeys.length})
                        </Button>
                      </Popconfirm>
                    )}
                  </div>

                  <Table
                    size="small"
                    loading={audioQuery.isLoading}
                    rowKey="id"
                    dataSource={filteredFiles}
                    rowSelection={{
                      type: "checkbox",
                      selectedRowKeys: liveSelectedKeys,
                      onChange: setLiveSelectedKeys,
                    }}
                    pagination={{ pageSize: 8 }}
                    locale={{
                      emptyText:
                        "Chưa có file nào trong project. Kéo thả 1 file audio/video hoặc quét Drop-zone ở khung trên để bắt đầu.",
                    }}
                    columns={[
                      {
                        title: "File & Nguồn",
                        key: "file",
                        render: (_, row) => {
                          const src = SOURCE_LABELS[row.source] ?? { label: row.source, color: "default" };
                          return (
                            <div>
                              <div className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
                                {row.name}
                              </div>
                              <Space size={4} wrap style={{ marginTop: 2 }}>
                                <Tag color={src.color} style={{ fontSize: 11, marginInlineEnd: 0 }}>
                                  {src.label}
                                </Tag>
                                <Tag
                                  color={row.media_kind === "video" ? "purple" : "cyan"}
                                  style={{ fontSize: 11, marginInlineEnd: 0 }}
                                >
                                  {row.media_kind === "video" ? "Video · Extract-only" : "Audio"}
                                </Tag>
                                {row.duration_s ? (
                                  <span className="mono" style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                                    {row.duration_s.toFixed(1)}s · {row.sample_rate ?? "?"}Hz
                                  </span>
                                ) : null}
                                {(row.segment_count ?? 0) > 0 && (
                                  <Tag color="green" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                                    {row.segment_count} đoạn
                                  </Tag>
                                )}
                              </Space>
                            </div>
                          );
                        },
                      },
                      {
                        title: "Tiến trình 6 bước Pipeline",
                        key: "jobs",
                        render: (_, row) => (
                          <Space wrap size={[4, 4]}>
                            {row.jobs.map((j) => renderStepPill(j.step, j.state, j.error))}
                          </Space>
                        ),
                      },
                      {
                        title: "File đã lưu",
                        key: "artifacts",
                        render: (_, row) => (
                          <Space wrap size={[4, 4]}>
                            {row.artifacts.map((art) => (
                              <Tooltip key={`${art.kind}-${art.uri}`} title={art.uri}>
                                <Tag
                                  style={{ fontSize: 11, marginInlineEnd: 0, cursor: "pointer" }}
                                  color={art.kind === "archival_audio" ? "purple" : art.kind === "wav_16k" ? "cyan" : "default"}
                                  onClick={() => setDetailAudioId(row.id)}
                                >
                                  {art.kind === "original"
                                    ? "original"
                                    : art.kind === "archival_audio"
                                      ? "flac"
                                      : art.kind === "wav_16k"
                                        ? "16k.wav"
                                        : "peaks"}
                                </Tag>
                              </Tooltip>
                            ))}
                          </Space>
                        ),
                      },
                      {
                        title: "Thao tác",
                        key: "actions",
                        align: "right",
                        render: (_, row) => (
                          <Space size={4}>
                            <Button
                              size="small"
                              icon={<EyeOutlined />}
                              onClick={() => setDetailAudioId(row.id)}
                            >
                              Chi tiết
                            </Button>
                            {row.status === "todo" && (
                              <Button
                                size="small"
                                type="link"
                                icon={<AudioOutlined />}
                                onClick={() => navigate(`/editor/${row.id}`)}
                              >
                                Editor
                              </Button>
                            )}
                            <Popconfirm
                              title={`Xóa file "${row.name}"?`}
                              description="Xóa bản ghi DB, đoạn VAD/transcript và artifact chuẩn hóa. File gốc Drop-zone / MinIO incoming không bị xóa."
                              okText="Xóa"
                              cancelText="Hủy"
                              okButtonProps={{ danger: true, loading: deletingId === row.id }}
                              onConfirm={() => deleteAudioMutation.mutate(row.id)}
                            >
                              <Button
                                size="small"
                                danger
                                icon={<DeleteOutlined />}
                                loading={deletingId === row.id}
                              >
                                Xóa
                              </Button>
                            </Popconfirm>
                          </Space>
                        ),
                      },
                    ]}
                  />
                </Space>
              ),
            },
            {
              key: "assign",
              label: `Sẵn sàng gán nhãn (${readyFiles.length})`,
              children: (
                <Row gutter={[12, 12]}>
                  <Col xs={24} lg={15}>
                    <Table
                      size="small"
                      pagination={{ pageSize: 8 }}
                      rowKey="id"
                      dataSource={readyFiles}
                      locale={{ emptyText: "Chưa có file hoàn tất pipeline để mở gán nhãn." }}
                      columns={[
                        { title: "File", dataIndex: "name", key: "name", render: (v: string) => <span className="mono">{v}</span> },
                        {
                          title: "Thời lượng",
                          dataIndex: "duration_s",
                          key: "duration_s",
                          render: (v?: number | null) => (v ? `${v.toFixed(1)} s` : "—"),
                        },
                        { title: "Đoạn VAD", dataIndex: "segment_count", key: "segment_count", align: "right" },
                        { title: "Nguồn", dataIndex: "source", key: "source" },
                        {
                          title: "",
                          key: "open",
                          align: "right",
                          render: (_, row) => (
                            <Button
                              size="small"
                              type="primary"
                              icon={<AudioOutlined />}
                              onClick={() => navigate(`/editor/${row.id}`)}
                            >
                              Mở Editor
                            </Button>
                          ),
                        },
                      ]}
                    />
                  </Col>
                  <Col xs={24} lg={9}>
                    <Card size="small" title="Phân công nhiều người dùng" style={{ borderColor: "var(--color-border)" }}>
                      <Alert
                        type="info"
                        showIcon
                        message="Chưa kích hoạt chia tải đa người dùng"
                        description="Chức năng giao file theo tải cho từng Annotator/Reviewer sẽ hoạt động sau khi hoàn thiện module Auth/Users. Hiện tại bạn có thể mở trực tiếp mọi file sẵn sàng ở bên trái."
                      />
                    </Card>
                  </Col>
                </Row>
              ),
            },
            {
              key: "sync-log",
              label: `Lịch sử đợt quét (${syncLogs.length})`,
              children: (
                <Table
                  size="small"
                  pagination={{ pageSize: 6 }}
                  dataSource={syncLogs}
                  locale={{ emptyText: "Chưa có đợt quét Drop-zone hoặc MinIO nào trong phiên này." }}
                  columns={[
                    { title: "Lúc", dataIndex: "at", key: "at", width: 90 },
                    {
                      title: "Nguồn",
                      key: "mode",
                      render: (_, row) => (
                        <Space size={4}>
                          <Tag color={row.mode === "dropzone" ? "geekblue" : "purple"}>
                            {row.mode === "dropzone" ? "Drop-zone" : "MinIO"}
                          </Tag>
                          {row.dryRun && <Tag>Dry-run</Tag>}
                        </Space>
                      ),
                    },
                    {
                      title: "Thống kê",
                      key: "stats",
                      render: (_, row) => (
                        <span className="mono" style={{ fontSize: 12 }}>
                          quét {row.response.scanned} · thêm {row.response.queued} · trùng{" "}
                          {row.response.skipped_duplicate} · bỏ qua {row.response.skipped_unsupported}
                        </span>
                      ),
                    },
                    {
                      title: "Xem lại",
                      key: "inspect",
                      render: (_, row) => (
                        <Button size="small" type="link" onClick={() => setPreviewResponse(row.response)}>
                          Xem chi tiết file
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>

      <AudioDetailDrawer
        audio={detailAudio}
        open={Boolean(detailAudio)}
        onClose={() => setDetailAudioId(null)}
        onRerunStep={handleRerunStep}
        rerunningStep={rerunningStep}
        onDelete={(audioId) => deleteAudioMutation.mutate(audioId)}
        deletingId={deletingId}
      />
    </Space>
  );
}
