import {
  AudioOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  DeleteOutlined,
  DownOutlined,
  EyeOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
  TeamOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Popconfirm,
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
import { useAuth } from "../context/RolePreviewContext";

type IngestSyncResponse = components["schemas"]["IngestSyncResponse"];
type IngestItemPreview = components["schemas"]["IngestItemPreview"];
type DeleteAudioResponse = components["schemas"]["DeleteAudioResponse"];
type BatchDeleteAudioResponse = components["schemas"]["BatchDeleteAudioResponse"];
type BatchAssignSplitResponse = components["schemas"]["BatchAssignSplitResponse"];
type ProjectMember = components["schemas"]["ProjectMemberResponse"];

interface SyncLogEntry {
  key: string;
  at: string;
  mode: "dropzone" | "minio";
  dryRun: boolean;
  response: IngestSyncResponse;
}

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

const SOURCE_SHORT: Record<string, string> = {
  upload: "Upload",
  dropzone: "Drop-zone",
  minio_sync: "MinIO",
  minio_webhook: "Webhook",
};

function renderCompactStepPill(step: string, state: string, error?: string | null) {
  let color = "#64748B";
  let bg = "#F1F5F9";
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
    color = "#64748B";
    bg = "#F1F5F9";
    icon = <MinusCircleOutlined />;
  }

  const label = STEP_SHORT[step] ?? step;
  const tip =
    state === "not_ready"
      ? `${label}: Not ready (chưa tích hợp)`
      : `${label}: ${state}${error ? ` — ${error}` : ""}`;

  return (
    <Tooltip key={step} title={tip}>
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          padding: "1px 6px",
          borderRadius: 999,
          fontSize: 11,
          fontWeight: 500,
          color,
          background: bg,
          whiteSpace: "nowrap",
        }}
      >
        {icon}
        {label}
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

function shortMemberName(member: ProjectMember): string {
  const name = (member.full_name || member.email.split("@")[0]).trim();
  const parts = name.split(/\s+/);
  return parts.length >= 2 ? parts[parts.length - 1] : name;
}

export default function FilesAndAssignPage() {
  const { activeProjectId, notify } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [ingestCollapsed, setIngestCollapsed] = useState(false);
  const [consentOk, setConsentOk] = useState(true);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [dropzoneSubdir, setDropzoneSubdir] = useState("");
  const [minioPrefix, setMinioPrefix] = useState("");
  const [previewResponse, setPreviewResponse] = useState<IngestSyncResponse | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>([]);

  const [statusFilter, setStatusFilter] = useState<
    "all" | "pending" | "unassigned" | "assigned" | "failed"
  >("all");
  const [searchText, setSearchText] = useState("");
  const [selectedAudioKeys, setSelectedAudioKeys] = useState<Key[]>([]);
  const [selectedAssigneeIds, setSelectedAssigneeIds] = useState<string[]>([]);
  const [assignMode, setAssignMode] = useState<"rebalance" | "replace">("rebalance");
  const [assignDueDate, setAssignDueDate] = useState("");

  const [detailAudioId, setDetailAudioId] = useState<string | null>(null);
  const [rerunningStep, setRerunningStep] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const audioQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["project-audio", activeProjectId],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/projects/${activeProjectId}/audio`),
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

  const membersQuery = useQuery<ProjectMember[]>({
    queryKey: ["project-members", activeProjectId],
    queryFn: () => apiFetch<ProjectMember[]>(`/projects/${activeProjectId}/members`),
    retry: 1,
  });

  const activeMembers = useMemo(
    () => (membersQuery.data ?? []).filter((m) => m.active),
    [membersQuery.data],
  );

  const allFiles = audioQuery.data ?? [];
  const activeCount = allFiles.filter((f) => f.status === "pending").length;
  const failedCount = allFiles.filter((f) => f.status === "failed").length;
  const unassignedCount = allFiles.filter(
    (f) => (f.assignments?.length ?? 0) === 0 && !f.assignee_id,
  ).length;
  const assignedCount = allFiles.length - unassignedCount;

  const filteredFiles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allFiles.filter((f) => {
      if (q && !f.name.toLowerCase().includes(q)) return false;
      const isAssigned = (f.assignments?.length ?? 0) > 0 || Boolean(f.assignee_id);
      if (statusFilter === "pending") return f.status === "pending";
      if (statusFilter === "failed") return f.status === "failed";
      if (statusFilter === "unassigned") return !isAssigned;
      if (statusFilter === "assigned") return isAssigned;
      return true;
    });
  }, [allFiles, statusFilter, searchText]);

  const selectedFiles = useMemo(() => {
    const keySet = new Set(selectedAudioKeys.map(String));
    return allFiles.filter((f) => keySet.has(f.id));
  }, [allFiles, selectedAudioKeys]);

  const selectedTotalSegments = useMemo(
    () => selectedFiles.reduce((sum, f) => sum + (f.segment_count ?? 0), 0),
    [selectedFiles],
  );

  const selectedRemainingSegments = useMemo(
    () =>
      selectedFiles.reduce(
        (sum, f) => sum + (f.remaining_segment_count ?? f.segment_count ?? 0),
        0,
      ),
    [selectedFiles],
  );

  const selectedPreservedDoneSegments = Math.max(
    0,
    selectedTotalSegments - selectedRemainingSegments,
  );

  const existingActiveOwnerIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const f of selectedFiles) {
      for (const a of f.assignments ?? []) {
        if ((a.remaining_segment_count ?? 0) > 0 && !seen.has(a.assignee_id)) {
          seen.add(a.assignee_id);
          ids.push(a.assignee_id);
        }
      }
    }
    return ids;
  }, [selectedFiles]);

  const effectiveParticipantIds = useMemo(() => {
    if (assignMode === "rebalance") {
      const merged = [...existingActiveOwnerIds];
      const seen = new Set(merged);
      for (const uid of selectedAssigneeIds) {
        if (!seen.has(uid)) {
          seen.add(uid);
          merged.push(uid);
        }
      }
      return merged;
    }
    return [...selectedAssigneeIds];
  }, [assignMode, existingActiveOwnerIds, selectedAssigneeIds]);

  const selectedHasAssignments = useMemo(
    () =>
      selectedFiles.some(
        (f) => (f.assignments?.length ?? 0) > 0 || Boolean(f.assignee_id),
      ),
    [selectedFiles],
  );

  const memberById = useMemo(() => {
    const map = new Map<string, ProjectMember>();
    for (const m of activeMembers) map.set(m.user_id, m);
    return map;
  }, [activeMembers]);

  const splitPreview = useMemo(() => {
    const k = effectiveParticipantIds.length;
    if (k === 0 || selectedFiles.length === 0 || selectedRemainingSegments === 0) return [];
    const base = Math.floor(selectedRemainingSegments / k);
    const rem = selectedRemainingSegments % k;
    return effectiveParticipantIds
      .map((uid, idx) => {
        const m = memberById.get(uid);
        const name = m ? shortMemberName(m) : uid.slice(0, 6);
        return { name, count: base + (idx < rem ? 1 : 0), isFull: k === 1 && selectedPreservedDoneSegments === 0 };
      });
  }, [
    effectiveParticipantIds,
    selectedFiles.length,
    selectedRemainingSegments,
    selectedPreservedDoneSegments,
    memberById,
  ]);

  const toggleAssignee = (uid: string) => {
    setSelectedAssigneeIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid],
    );
  };

  const detailAudio = useMemo(
    () => allFiles.find((f) => f.id === detailAudioId) ?? null,
    [allFiles, detailAudioId],
  );

  const dropzoneMutation = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<IngestSyncResponse>(`/projects/${activeProjectId}/ingest/dropzone:sync`, {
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
        notify(
          "info",
          `Xem trước Drop-zone: quét ${res.scanned} file → ${res.queued} sẽ thêm, ${res.skipped_duplicate} trùng.`,
        );
      } else {
        notify(
          "success",
          `Đã quét Drop-zone: xếp hàng ${res.queued} file mới, bỏ qua ${res.skipped_duplicate} trùng.`,
        );
        queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
      }
    },
    onError: (err: Error) => notify("error", `Lỗi quét Drop-zone: ${err.message}`),
  });

  const minioMutation = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<IngestSyncResponse>(`/projects/${activeProjectId}/ingest/minio:sync`, {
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
        queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
      }
    },
    onError: (err: Error) => notify("error", `Lỗi sync MinIO: ${err.message}`),
  });

  const assignSplitMutation = useMutation({
    mutationFn: (payload: {
      audio_ids: string[];
      assignee_ids: string[];
      mode?: "rebalance" | "replace";
      due_at?: string | null;
    }) =>
      apiFetch<BatchAssignSplitResponse>(`/projects/${activeProjectId}/audio:assign-split`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: async (res, vars) => {
      await queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
      await queryClient.invalidateQueries({ queryKey: ["project-members", activeProjectId] });
      await queryClient.invalidateQueries({ queryKey: ["my-queue"] });
      if (vars.assignee_ids.length === 0) {
        notify("success", `Đã hủy phân công cho ${res.updated_audio_count} file.`);
      } else if (res.per_assignee.length === 1 && res.preserved_done_segments === 0) {
        const who = res.per_assignee[0]?.assignee_name ?? "thành viên";
        notify("success", `Đã giao ${res.updated_audio_count} file cho ${who}.`);
      } else {
        const summary = res.per_assignee
          .map((p) => `${p.assignee_name}: còn ${p.remaining_segment_count}đ`)
          .join(" · ");
        notify(
          "success",
          `Đã san đều ${res.remaining_segments} đoạn chưa làm (giữ ${res.preserved_done_segments} đã làm, chuyển ${res.moved_segments} đoạn từ cuối) → ${summary}.`,
        );
      }
    },
    onError: (err: Error) => notify("error", `Lỗi phân công: ${err.message}`),
  });

  const handleCustomUpload: UploadProps["customRequest"] = async (options) => {
    const file = options.file as File;
    setUploadingFiles((prev) => [...prev, file.name]);
    const formData = new FormData();
    formData.append("file", file);
    formData.append("consent_ok", String(consentOk));
    try {
      const created = await apiUploadFormData<AudioFileDetail>(
        `/projects/${activeProjectId}/audio`,
        formData,
      );
      notify(
        "success",
        `Đã tải "${created.name}" (${created.media_kind === "video" ? "Video extract-only" : "Audio"}) và xếp hàng xử lý.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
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
      await queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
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
      setSelectedAudioKeys((prev) => prev.filter((k) => k !== res.id));
      if (detailAudioId === res.id) setDetailAudioId(null);
      await queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
      await queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] });
      notify("success", `Đã xóa file "${res.name}".`);
    },
    onError: (err: Error) => notify("error", `Không thể xóa file: ${err.message}`),
    onSettled: () => setDeletingId(null),
  });

  const batchDeleteMutation = useMutation({
    mutationFn: (audioIds: string[]) =>
      apiFetch<BatchDeleteAudioResponse>(`/projects/${activeProjectId}/audio:batch-delete`, {
        method: "POST",
        body: JSON.stringify({ audio_ids: audioIds }),
      }),
    onSuccess: async (res) => {
      const deletedSet = new Set(res.deleted_ids ?? []);
      setSelectedAudioKeys((prev) => prev.filter((k) => !deletedSet.has(String(k))));
      if (detailAudioId && deletedSet.has(detailAudioId)) setDetailAudioId(null);
      await queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] });
      await queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] });
      notify("success", `Đã xóa ${res.deleted_count} file đã chọn.`);
    },
    onError: (err: Error) => notify("error", `Lỗi xóa hàng loạt: ${err.message}`),
  });

  const canAssignSplit =
    selectedFiles.length > 0 &&
    selectedAssigneeIds.length > 0 &&
    !(effectiveParticipantIds.length >= 2 && selectedRemainingSegments === 0);

  const isRebalancingExisting =
    assignMode === "rebalance" && existingActiveOwnerIds.length > 0;

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
        }}
      >
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            Trung tâm Dữ liệu, Pipeline &amp; Phân công
          </h1>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            Nhập dữ liệu, theo dõi 6 bước pipeline và chia đều đoạn cho nhiều Annotator trên cùng một màn hình
          </Typography.Text>
        </div>
        <Space size={10}>
          <Badge
            status={activeCount > 0 ? "processing" : "success"}
            text={activeCount > 0 ? `${activeCount} đang xử lý` : "Sẵn sàng"}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              audioQuery.refetch();
              membersQuery.refetch();
            }}
            loading={audioQuery.isFetching}
          >
            Làm mới
          </Button>
        </Space>
      </div>

      {audioQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được Backend API (:8000)"
          description={(audioQuery.error as Error).message}
        />
      )}

      {/* Compact Collapsible Ingest Card */}
      <Card
        size="small"
        style={{ borderColor: "var(--color-border)" }}
        styles={{ body: { padding: ingestCollapsed ? "0 16px" : "8px 16px 12px" } }}
        title={
          <Space size={8}>
            <span>Nhập dữ liệu · {activeProjectId}</span>
            <Tag style={{ fontSize: 11, marginInlineEnd: 0 }}>Audio &amp; Video Extract-only</Tag>
          </Space>
        }
        extra={
          <Space size={12}>
            <Space size={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                Consent:
              </Typography.Text>
              <Switch
                size="small"
                checked={consentOk}
                onChange={setConsentOk}
                aria-label="Đánh dấu file đã có sự đồng ý"
              />
            </Space>
            <Button
              size="small"
              type="text"
              icon={ingestCollapsed ? <DownOutlined /> : <UpOutlined />}
              onClick={() => setIngestCollapsed((v) => !v)}
            >
              {ingestCollapsed ? "Mở rộng" : "Thu gọn"}
            </Button>
          </Space>
        }
      >
        {!ingestCollapsed && (
          <>
            <Tabs
              size="small"
              style={{ marginTop: -4 }}
              items={[
                {
                  key: "upload",
                  label: (
                    <span>
                      <InboxOutlined aria-hidden="true" /> Upload file lẻ
                    </span>
                  ),
                  children: (
                    <Space direction="vertical" size={8} style={{ width: "100%" }}>
                      <Upload.Dragger
                        multiple
                        showUploadList={false}
                        accept={ACCEPTED_EXTENSIONS}
                        customRequest={handleCustomUpload}
                        disabled={audioQuery.isError}
                        style={{ padding: "6px 12px" }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 12,
                            flexWrap: "wrap",
                            padding: "4px 8px",
                          }}
                        >
                          <InboxOutlined
                            aria-hidden="true"
                            style={{ fontSize: 22, color: "var(--color-primary)" }}
                          />
                          <div style={{ textAlign: "left" }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>
                              Kéo thả hoặc bấm để chọn Audio (WAV/MP3/M4A/FLAC/OGG...) hoặc Video (MP4/MOV/MKV/WEBM...)
                            </div>
                            <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                              Video tự động tách audio lossless FLAC + WAV 16 kHz bằng ffmpeg -vn
                            </div>
                          </div>
                        </div>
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
                    <Space wrap size={8}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        <code className="mono">./data/incoming/{activeProjectId}/</code>
                      </Typography.Text>
                      <Input
                        size="small"
                        placeholder="Thư mục con (tùy chọn)"
                        value={dropzoneSubdir}
                        onChange={(e) => setDropzoneSubdir(e.target.value)}
                        style={{ width: 200 }}
                      />
                      <Button
                        size="small"
                        icon={<EyeOutlined />}
                        loading={dropzoneMutation.isPending}
                        onClick={() => dropzoneMutation.mutate(true)}
                      >
                        Xem trước
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        icon={<SyncOutlined />}
                        loading={dropzoneMutation.isPending}
                        onClick={() => dropzoneMutation.mutate(false)}
                      >
                        Quét &amp; Xử lý
                      </Button>
                    </Space>
                  ),
                },
                {
                  key: "minio",
                  label: (
                    <span>
                      <CloudServerOutlined aria-hidden="true" /> MinIO (incoming/)
                    </span>
                  ),
                  children: (
                    <Space wrap size={8}>
                      <code
                        className="mono"
                        style={{
                          padding: "2px 8px",
                          fontSize: 11,
                          background: "#F8FAFC",
                          border: "1px solid var(--color-border)",
                          borderRadius: 4,
                        }}
                      >
                        mc mirror /data local/incoming/{activeProjectId}/
                      </code>
                      <Input
                        size="small"
                        placeholder="Prefix (tùy chọn)"
                        value={minioPrefix}
                        onChange={(e) => setMinioPrefix(e.target.value)}
                        style={{ width: 180 }}
                      />
                      <Button
                        size="small"
                        icon={<EyeOutlined />}
                        loading={minioMutation.isPending}
                        onClick={() => minioMutation.mutate(true)}
                      >
                        Xem trước
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        icon={<SyncOutlined />}
                        loading={minioMutation.isPending}
                        onClick={() => minioMutation.mutate(false)}
                      >
                        Sync MinIO
                      </Button>
                    </Space>
                  ),
                },
              ]}
            />

            {previewResponse && (
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: "1px solid var(--color-border)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 8,
                    marginBottom: 6,
                  }}
                >
                  <Space wrap size={4}>
                    <Typography.Text strong style={{ fontSize: 12 }}>
                      Kết quả quét ({previewResponse.source}):
                    </Typography.Text>
                    <Tag>Quét: {previewResponse.scanned}</Tag>
                    <Tag color="success">Thêm: {previewResponse.queued}</Tag>
                    <Tag color="warning">Trùng: {previewResponse.skipped_duplicate}</Tag>
                    <Tag>Bỏ qua: {previewResponse.skipped_unsupported}</Tag>
                  </Space>
                  <Button size="small" type="link" onClick={() => setPreviewResponse(null)}>
                    Ẩn
                  </Button>
                </div>
                {(previewResponse.items?.length ?? 0) > 0 && (
                  <Table
                    size="small"
                    pagination={{ pageSize: 4 }}
                    rowKey={(r) => `${r.source_key}-${r.action}`}
                    dataSource={previewResponse.items}
                    columns={[
                      {
                        title: "Tên file",
                        dataIndex: "name",
                        key: "name",
                        render: (v: string) => <span className="mono">{v}</span>,
                      },
                      {
                        title: "Loại",
                        dataIndex: "media_kind",
                        key: "media_kind",
                        width: 90,
                        render: (v: string) => (
                          <Tag color={v === "video" ? "purple" : v === "audio" ? "cyan" : "default"}>
                            {v}
                          </Tag>
                        ),
                      },
                      {
                        title: "Kết quả",
                        dataIndex: "action",
                        key: "action",
                        width: 120,
                        render: renderPreviewActionTag,
                      },
                      { title: "Chi tiết", dataIndex: "reason", key: "reason" },
                    ]}
                  />
                )}
              </div>
            )}
          </>
        )}
      </Card>

      {/* Unified Pipeline + Assignment Card */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          items={[
            {
              key: "unified",
              label: `Danh sách File, Pipeline & Phân công (${allFiles.length})`,
              children: (
                <Space direction="vertical" size={12} style={{ width: "100%" }}>
                  {/* Sequential Multi-Annotator Split Bar */}
                  <div
                    style={{
                      padding: "10px 14px",
                      background: "#F0F9FF",
                      border: "1px solid #BAE6FD",
                      borderRadius: "var(--radius-sm)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <Space size={6} wrap>
                        <TeamOutlined style={{ color: "var(--color-primary)" }} />
                        <Typography.Text strong style={{ fontSize: 13 }}>
                          Chọn liên tiếp Annotator để chia đều đoạn:
                        </Typography.Text>
                        {activeMembers.length > 0 && (
                          <>
                            <Button
                              size="small"
                              type="link"
                              style={{ padding: 0, height: "auto" }}
                              onClick={() =>
                                setSelectedAssigneeIds(activeMembers.map((m) => m.user_id))
                              }
                            >
                              Chọn tất cả
                            </Button>
                            {selectedAssigneeIds.length > 0 && (
                              <Button
                                size="small"
                                type="link"
                                style={{ padding: 0, height: "auto" }}
                                onClick={() => setSelectedAssigneeIds([])}
                              >
                                Bỏ chọn
                              </Button>
                            )}
                          </>
                        )}
                      </Space>

                      <Space wrap size={8}>
                        <Segmented
                          size="small"
                          value={assignMode}
                          onChange={(v) => setAssignMode(v as "rebalance" | "replace")}
                          options={[
                            { label: "San đều chưa làm (giữ người cũ)", value: "rebalance" },
                            { label: "Thay thế toàn bộ", value: "replace" },
                          ]}
                        />
                        <Input
                          type="date"
                          size="small"
                          value={assignDueDate}
                          onChange={(e) => setAssignDueDate(e.target.value)}
                          style={{ width: 142 }}
                          aria-label="Hạn hoàn thành"
                        />
                        <Button
                          size="small"
                          type="primary"
                          icon={<TeamOutlined />}
                          disabled={!canAssignSplit}
                          loading={assignSplitMutation.isPending}
                          onClick={() =>
                            assignSplitMutation.mutate({
                              audio_ids: selectedFiles.map((f) => f.id),
                              assignee_ids: selectedAssigneeIds,
                              mode: assignMode,
                              due_at: assignDueDate
                                ? new Date(`${assignDueDate}T23:59:59Z`).toISOString()
                                : null,
                            })
                          }
                        >
                          {isRebalancingExisting
                            ? `San đều chưa làm (${effectiveParticipantIds.length} người)`
                            : effectiveParticipantIds.length <= 1
                              ? "Giao file"
                              : `Chia đều đoạn (${effectiveParticipantIds.length} người)`}
                        </Button>
                        {selectedHasAssignments && (
                          <Popconfirm
                            title={`Hủy giao ${selectedFiles.length} file đã chọn?`}
                            okText="Hủy giao"
                            cancelText="Đóng"
                            onConfirm={() =>
                              assignSplitMutation.mutate({
                                audio_ids: selectedFiles.map((f) => f.id),
                                assignee_ids: [],
                              })
                            }
                          >
                            <Button size="small" loading={assignSplitMutation.isPending}>
                              Hủy giao
                            </Button>
                          </Popconfirm>
                        )}
                      </Space>
                    </div>

                    {/* Member Chips */}
                    {activeMembers.length === 0 ? (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        Chưa có thành viên trong project.{" "}
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: 0, height: "auto" }}
                          onClick={() => navigate("/projects")}
                        >
                          Thêm Annotator tại Project &amp; Thành viên
                        </Button>
                      </Typography.Text>
                    ) : (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                        {activeMembers.map((m) => {
                          const orderIdx = selectedAssigneeIds.indexOf(m.user_id);
                          const isSelected = orderIdx !== -1;
                          return (
                            <Tooltip
                              key={m.user_id}
                              title={`${m.full_name || m.email} (${m.email}) · ${m.role} · đang giữ ${m.assigned_files_count} file`}
                            >
                              <button
                                type="button"
                                onClick={() => toggleAssignee(m.user_id)}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 6,
                                  padding: "3px 10px",
                                  borderRadius: 999,
                                  fontSize: 12,
                                  fontWeight: isSelected ? 600 : 400,
                                  cursor: "pointer",
                                  border: isSelected
                                    ? "1px solid var(--color-primary)"
                                    : "1px solid #CBD5E1",
                                  background: isSelected ? "var(--color-primary)" : "#FFFFFF",
                                  color: isSelected ? "#FFFFFF" : "var(--color-text)",
                                  transition: "all 0.15s ease",
                                }}
                              >
                                {isSelected && (
                                  <span
                                    style={{
                                      display: "inline-grid",
                                      placeItems: "center",
                                      width: 17,
                                      height: 17,
                                      borderRadius: "50%",
                                      background: "rgba(255,255,255,0.28)",
                                      fontSize: 10,
                                      fontWeight: 700,
                                    }}
                                  >
                                    #{orderIdx + 1}
                                  </span>
                                )}
                                <span>{m.full_name || m.email.split("@")[0]}</span>
                                <span
                                  style={{
                                    fontSize: 10,
                                    opacity: isSelected ? 0.9 : 0.65,
                                  }}
                                >
                                  ({m.role})
                                </span>
                              </button>
                            </Tooltip>
                          );
                        })}
                      </div>
                    )}

                    {/* Live Preview Line */}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {selectedFiles.length === 0
                        ? "Tích chọn 1 hoặc nhiều file bên dưới để giao / san đều đoạn chưa làm."
                        : selectedAssigneeIds.length === 0
                          ? `Đã chọn ${selectedFiles.length} file (${selectedRemainingSegments} đoạn chưa làm · ${selectedPreservedDoneSegments} đã làm). Bấm chọn người mới hoặc tất cả Annotator ở trên.`
                          : effectiveParticipantIds.length >= 2 && selectedRemainingSegments === 0
                            ? "Không còn đoạn chưa làm nào để san đều."
                            : `${
                                isRebalancingExisting
                                  ? `San đều ${selectedRemainingSegments} đoạn chưa làm (giữ nguyên ${selectedPreservedDoneSegments} đã làm, rút từ cuối người đang dư)`
                                  : `Xem trước (${selectedFiles.length} file · ${selectedRemainingSegments} đoạn)`
                              }: ${splitPreview
                                .map((p) =>
                                  p.isFull
                                    ? `${p.name}: cả file (${p.count}đ)`
                                    : `${p.name}: còn ${p.count}đ`,
                                )
                                .join(" · ")}`}
                    </Typography.Text>
                  </div>

                  {/* Filter & Search Toolbar */}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 8,
                      alignItems: "center",
                    }}
                  >
                    <Space wrap size={8}>
                      <Segmented
                        size="small"
                        value={statusFilter}
                        onChange={(v) => setStatusFilter(v as typeof statusFilter)}
                        options={[
                          { label: `Tất cả (${allFiles.length})`, value: "all" },
                          { label: `Đang chạy (${activeCount})`, value: "pending" },
                          { label: `Chưa giao (${unassignedCount})`, value: "unassigned" },
                          { label: `Đã giao (${assignedCount})`, value: "assigned" },
                          { label: `Lỗi (${failedCount})`, value: "failed" },
                        ]}
                      />
                      <Input
                        size="small"
                        allowClear
                        prefix={<SearchOutlined aria-hidden="true" />}
                        placeholder="Tìm tên file..."
                        value={searchText}
                        onChange={(e) => setSearchText(e.target.value)}
                        style={{ width: 200 }}
                      />
                    </Space>
                    {selectedAudioKeys.length > 0 && (
                      <Popconfirm
                        title={`Xóa ${selectedAudioKeys.length} file đã chọn?`}
                        description="Xóa bản ghi DB, đoạn VAD/transcript và artifact chuẩn hóa. File gốc Drop-zone / MinIO được giữ nguyên."
                        okText="Xóa"
                        cancelText="Hủy"
                        okButtonProps={{ danger: true, loading: batchDeleteMutation.isPending }}
                        onConfirm={() =>
                          batchDeleteMutation.mutate(selectedAudioKeys.map((k) => String(k)))
                        }
                      >
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          loading={batchDeleteMutation.isPending}
                        >
                          Xóa đã chọn ({selectedAudioKeys.length})
                        </Button>
                      </Popconfirm>
                    )}
                  </div>

                  {/* Clean Unified 4-Column Table */}
                  <Table
                    size="middle"
                    loading={audioQuery.isLoading}
                    rowKey="id"
                    dataSource={filteredFiles}
                    scroll={{ x: 880 }}
                    rowSelection={{
                      type: "checkbox",
                      selectedRowKeys: selectedAudioKeys,
                      onChange: setSelectedAudioKeys,
                    }}
                    pagination={{ pageSize: 10 }}
                    locale={{
                      emptyText:
                        "Chưa có file nào khớp bộ lọc. Kéo thả file hoặc quét Drop-zone ở khung trên để bắt đầu.",
                    }}
                    columns={[
                      {
                        title: "File",
                        key: "file",
                        width: 240,
                        render: (_, row) => (
                          <div style={{ minWidth: 180 }}>
                            <div
                              className="mono"
                              style={{
                                fontWeight: 600,
                                fontSize: 13,
                                wordBreak: "break-word",
                              }}
                            >
                              {row.name}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "var(--color-text-muted)",
                                marginTop: 2,
                              }}
                            >
                              {SOURCE_SHORT[row.source] ?? row.source} ·{" "}
                              {row.media_kind === "video" ? "Video" : "Audio"}
                              {row.duration_s ? ` · ${row.duration_s.toFixed(1)}s` : ""}
                              {" · "}
                              <strong style={{ color: "var(--color-text)" }}>
                                {row.segment_count ?? 0} đoạn
                              </strong>
                            </div>
                          </div>
                        ),
                      },
                      {
                        title: "Tiến trình Pipeline",
                        key: "jobs",
                        width: 270,
                        render: (_, row) => (
                          <div
                            onClick={() => setDetailAudioId(row.id)}
                            style={{ cursor: "pointer", display: "flex", flexWrap: "wrap", gap: 4 }}
                          >
                            {row.jobs.map((j) => renderCompactStepPill(j.step, j.state, j.error))}
                          </div>
                        ),
                      },
                      {
                        title: "Phân công",
                        key: "assignments",
                        width: 220,
                        render: (_, row) => {
                          const list = row.assignments ?? [];
                          if (list.length === 0) {
                            return <Tag style={{ marginInlineEnd: 0 }}>Chưa giao</Tag>;
                          }
                          return (
                            <Space wrap size={[4, 4]}>
                              {list.map((a) => {
                                const doneCnt = a.done_segment_count ?? 0;
                                const remCnt = a.remaining_segment_count ?? a.segment_count;
                                const tip = `${a.assignee_name} (${a.assignee_email}) · Đã làm ${doneCnt} · Chưa làm ${remCnt} · ${a.state}${a.due_at ? ` · hạn ${new Date(a.due_at).toLocaleDateString("vi-VN")}` : ""}`;
                                const shortLabel = a.assignee_name.trim().split(/\s+/).slice(-1)[0];
                                const labelBody = a.is_full_file
                                  ? doneCnt > 0
                                    ? `cả file · còn ${remCnt}`
                                    : "cả file"
                                  : doneCnt > 0
                                    ? `${a.segment_count}đ · còn ${remCnt}`
                                    : `${a.segment_count}đ`;
                                return (
                                  <Tooltip key={a.task_id} title={tip}>
                                    <Tag
                                      color={a.state === "done" || remCnt === 0 ? "success" : "cyan"}
                                      style={{ marginInlineEnd: 0 }}
                                    >
                                      {shortLabel} ({labelBody})
                                    </Tag>
                                  </Tooltip>
                                );
                              })}
                            </Space>
                          );
                        },
                      },
                      {
                        title: "Thao tác",
                        key: "actions",
                        width: 170,
                        align: "right",
                        fixed: "right",
                        render: (_, row) => (
                          <Space size={4} style={{ whiteSpace: "nowrap" }}>
                            <Button
                              size="small"
                              icon={<EyeOutlined />}
                              onClick={() => setDetailAudioId(row.id)}
                            >
                              Chi tiết
                            </Button>
                            {row.status !== "pending" && (
                              <Button
                                size="small"
                                type="link"
                                icon={<AudioOutlined />}
                                style={{ paddingInline: 6 }}
                                onClick={() => navigate(`/editor/${row.id}`)}
                              >
                                Editor
                              </Button>
                            )}
                            <Popconfirm
                              title={`Xóa file "${row.name}"?`}
                              description="File gốc trong Drop-zone / MinIO incoming không bị xóa."
                              okText="Xóa"
                              cancelText="Hủy"
                              okButtonProps={{ danger: true, loading: deletingId === row.id }}
                              onConfirm={() => deleteAudioMutation.mutate(row.id)}
                            >
                              <Tooltip title="Xóa file">
                                <Button
                                  size="small"
                                  danger
                                  type="text"
                                  icon={<DeleteOutlined />}
                                  loading={deletingId === row.id}
                                  aria-label={`Xóa file ${row.name}`}
                                />
                              </Tooltip>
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
                      width: 150,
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
                      width: 120,
                      render: (_, row) => (
                        <Button
                          size="small"
                          type="link"
                          onClick={() => {
                            setIngestCollapsed(false);
                            setPreviewResponse(row.response);
                          }}
                        >
                          Xem chi tiết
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
