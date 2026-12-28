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
  LockOutlined,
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
  Select,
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
import {
  FileSegmentsExpandPanel,
  SegmentAllocationBar,
} from "../components/SegmentAllocationBar";
import { useAuth } from "../context/RolePreviewContext";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";
import { endOfDayVNToIso, formatTimeVN } from "../utils/datetime";

type IngestSyncResponse = components["schemas"]["IngestSyncResponse"];
type IngestItemPreview = components["schemas"]["IngestItemPreview"];
type DeleteAudioResponse = components["schemas"]["DeleteAudioResponse"];
type BatchDeleteAudioResponse = components["schemas"]["BatchDeleteAudioResponse"];
type BatchAssignSplitResponse = components["schemas"]["BatchAssignSplitResponse"];
type BatchAssignSegmentsResponse = components["schemas"]["BatchAssignSegmentsResponse"];
type ProjectSegmentPoolResponse = components["schemas"]["ProjectSegmentPoolResponse"];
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

const PRIORITY_META: Record<string, { label: string; dotClass: string }> = {
  red: { label: "Đỏ", dotClass: "priority-dot--red" },
  yellow: { label: "Vàng", dotClass: "priority-dot--yellow" },
  green: { label: "Xanh", dotClass: "priority-dot--green" },
};

function formatMs(ms: number): string {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

function renderCompactStepPill(step: string, state: string, error?: string | null) {
  let color = "#64748B";
  let bg = "#F1F5F9";
  let icon = <ClockCircleOutlined aria-hidden="true" />;

  if (state === "succeeded") {
    color = "#15803D";
    bg = "#DCFCE7";
    icon = <CheckCircleOutlined aria-hidden="true" />;
  } else if (state === "running") {
    color = "#0369A1";
    bg = "#E0F2FE";
    icon = <LoadingOutlined aria-hidden="true" />;
  } else if (state === "failed") {
    color = "#B91C1C";
    bg = "#FEE2E2";
    icon = <CloseCircleOutlined aria-hidden="true" />;
  } else if (state === "not_ready") {
    color = "#475569";
    bg = "#F1F5F9";
    icon = <PauseCircleOutlined aria-hidden="true" />;
  } else if (state === "skipped") {
    color = "#64748B";
    bg = "#F1F5F9";
    icon = <MinusCircleOutlined aria-hidden="true" />;
  }

  const label = STEP_SHORT[step] ?? step;
  const tip =
    state === "not_ready"
      ? `${label}: Chưa bật (chưa tích hợp)`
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

export default function FilesAndAssignPage() {
  const { activeProjectId, notify } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<"by-file" | "pool" | "sync-log">("by-file");
  const [ingestCollapsed, setIngestCollapsed] = useState(true);
  const [consentOk, setConsentOk] = useState(true);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [dropzoneSubdir, setDropzoneSubdir] = useState("");
  const [minioPrefix, setMinioPrefix] = useState("");
  const [previewResponse, setPreviewResponse] = useState<IngestSyncResponse | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>([]);

  // By-file filters & selection
  const [statusFilter, setStatusFilter] = useState<
    "all" | "pending" | "unassigned" | "assigned" | "failed"
  >("all");
  const [searchText, setSearchText] = useState("");
  const [selectedAudioKeys, setSelectedAudioKeys] = useState<Key[]>([]);
  const [expandedAudioKeys, setExpandedAudioKeys] = useState<Key[]>([]);

  // Segment Pool filters & selection
  const [poolAudioFilter, setPoolAudioFilter] = useState<string>("all");
  const [poolAssigneeFilter, setPoolAssigneeFilter] = useState<string>("all");
  const [poolPriorityFilter, setPoolPriorityFilter] = useState<string>("all");
  const [poolWorkState, setPoolWorkState] = useState<"all" | "todo" | "done">("all");
  const [poolSearch, setPoolSearch] = useState("");
  const [selectedPoolSegKeys, setSelectedPoolSegKeys] = useState<Key[]>([]);

  // Shared Annotator assignment controls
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

  const poolQueryString = useMemo(() => {
    const params = new URLSearchParams();
    if (poolAudioFilter !== "all") params.set("audio_id", poolAudioFilter);
    if (poolAssigneeFilter !== "all") params.set("assignee_id", poolAssigneeFilter);
    if (poolPriorityFilter !== "all") params.set("priority", poolPriorityFilter);
    if (poolWorkState !== "all") params.set("work_state", poolWorkState);
    if (poolSearch.trim()) params.set("q", poolSearch.trim());
    params.set("limit", "300");
    return params.toString();
  }, [poolAudioFilter, poolAssigneeFilter, poolPriorityFilter, poolWorkState, poolSearch]);

  const poolQuery = useQuery<ProjectSegmentPoolResponse>({
    queryKey: ["project-segments", activeProjectId, poolQueryString],
    queryFn: () =>
      apiFetch<ProjectSegmentPoolResponse>(
        `/projects/${activeProjectId}/segments?${poolQueryString}`,
      ),
    enabled: Boolean(activeProjectId && activeTab === "pool"),
    retry: 1,
  });

  const activeMembers = useMemo(
    () => (membersQuery.data ?? []).filter((m) => m.active),
    [membersQuery.data],
  );

  const memberById = useMemo(() => {
    const map = new Map<string, ProjectMember>();
    for (const m of activeMembers) map.set(m.user_id, m);
    return map;
  }, [activeMembers]);

  const allFiles = audioQuery.data ?? [];
  const fileKpis = useMemo(() => {
    let totalSegments = 0;
    let unassignedSegments = 0;
    let doneSegments = 0;
    let pendingFiles = 0;
    let failedFiles = 0;
    let unassignedFiles = 0;
    for (const f of allFiles) {
      totalSegments += f.segment_count ?? 0;
      unassignedSegments += f.unassigned_segment_count ?? 0;
      doneSegments += f.done_segment_count ?? 0;
      if (f.status === "pending") pendingFiles += 1;
      if (f.status === "failed") failedFiles += 1;
      if ((f.assignments?.length ?? 0) === 0 && !f.assignee_id) unassignedFiles += 1;
    }
    const assignedTodoSegments = Math.max(0, totalSegments - unassignedSegments - doneSegments);
    return {
      totalSegments,
      unassignedSegments,
      doneSegments,
      assignedTodoSegments,
      pendingFiles,
      failedFiles,
      unassignedFiles,
      assignedFiles: allFiles.length - unassignedFiles,
    };
  }, [allFiles]);

  const filteredFiles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allFiles.filter((f) => {
      if (q && !f.name.toLowerCase().includes(q)) return false;
      const isFullyUnassigned = (f.assignments?.length ?? 0) === 0 && !f.assignee_id;
      const hasUnassignedSegs = (f.unassigned_segment_count ?? 0) > 0;
      if (statusFilter === "pending") return f.status === "pending";
      if (statusFilter === "failed") return f.status === "failed";
      if (statusFilter === "unassigned") return isFullyUnassigned || hasUnassignedSegs;
      if (statusFilter === "assigned") return !isFullyUnassigned;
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

  const splitPreview = useMemo(() => {
    const k = effectiveParticipantIds.length;
    if (k === 0 || selectedFiles.length === 0 || selectedRemainingSegments === 0) return [];
    const base = Math.floor(selectedRemainingSegments / k);
    const rem = selectedRemainingSegments % k;
    return effectiveParticipantIds.map((uid, idx) => {
      const m = memberById.get(uid);
      return {
        name: m ? shortDisplayName(m.full_name, m.email) : uid.slice(0, 6),
        count: base + (idx < rem ? 1 : 0),
      };
    });
  }, [effectiveParticipantIds, selectedFiles.length, selectedRemainingSegments, memberById]);

  const poolItems = poolQuery.data?.items ?? [];
  const selectedPoolIds = useMemo(
    () => selectedPoolSegKeys.map(String),
    [selectedPoolSegKeys],
  );
  const selectedPoolPreview = useMemo(() => {
    const k = selectedAssigneeIds.length;
    const n = selectedPoolIds.length;
    if (k === 0 || n === 0) return [];
    const base = Math.floor(n / k);
    const rem = n % k;
    return selectedAssigneeIds.map((uid, idx) => {
      const m = memberById.get(uid);
      return {
        name: m ? shortDisplayName(m.full_name, m.email) : uid.slice(0, 6),
        count: base + (idx < rem ? 1 : 0),
      };
    });
  }, [selectedAssigneeIds, selectedPoolIds.length, memberById]);

  const selectedAssigneeSummary = useMemo(() => {
    if (selectedAssigneeIds.length === 1) {
      const m = memberById.get(selectedAssigneeIds[0]);
      return m ? shortDisplayName(m.full_name, m.email) : "";
    }
    return "";
  }, [selectedAssigneeIds, memberById]);

  const selectedHasAssignments = useMemo(
    () =>
      selectedFiles.some(
        (f) => (f.assignments?.length ?? 0) > 0 || Boolean(f.assignee_id),
      ),
    [selectedFiles],
  );

  const selectedPoolHasAssigned = useMemo(() => {
    const set = new Set(selectedPoolIds);
    return poolItems.some((item) => set.has(item.id) && Boolean(item.assignee_id) && !item.is_done);
  }, [poolItems, selectedPoolIds]);

  const toggleAssignee = (uid: string) => {
    setSelectedAssigneeIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid],
    );
  };

  const toggleExpandAudio = (audioId: string) => {
    setExpandedAudioKeys((prev) =>
      prev.includes(audioId) ? prev.filter((k) => k !== audioId) : [...prev, audioId],
    );
  };

  const detailAudio = useMemo(
    () => allFiles.find((f) => f.id === detailAudioId) ?? null,
    [allFiles, detailAudioId],
  );

  const invalidateAssignmentQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-segments", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["audio-segments"] }),
      queryClient.invalidateQueries({ queryKey: ["project-members", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["my-queue"] }),
    ]);
  };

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
          at: formatTimeVN(new Date()),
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
          at: formatTimeVN(new Date()),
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
      await invalidateAssignmentQueries();
      if (vars.assignee_ids.length === 0) {
        notify("success", `Đã gỡ phân đoạn chưa làm trên ${res.updated_audio_count} file.`);
      } else {
        const summary = res.per_assignee
          .map((p) => `${shortDisplayName(p.assignee_name)}: còn ${p.remaining_segment_count}đ`)
          .join(" · ");
        notify(
          "success",
          `Đã phân bổ ${res.remaining_segments} đoạn chưa làm (giữ ${res.preserved_done_segments} đã làm, chuyển ${res.moved_segments}đ) → ${summary}.`,
        );
      }
    },
    onError: (err: Error) => notify("error", `Lỗi phân đoạn: ${err.message}`),
  });

  const assignSegmentsMutation = useMutation({
    mutationFn: (payload: {
      segment_ids: string[];
      assignee_ids: string[];
      due_at?: string | null;
    }) =>
      apiFetch<BatchAssignSegmentsResponse>(`/projects/${activeProjectId}/segments:assign`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: async (res, vars) => {
      await invalidateAssignmentQueries();
      setSelectedPoolSegKeys([]);
      if (vars.assignee_ids.length === 0) {
        notify(
          "success",
          `Đã gỡ phân công ${res.unassigned_count} đoạn${res.skipped_done_segments > 0 ? ` (giữ ${res.skipped_done_segments} đoạn đã làm)` : ""}.`,
        );
      } else {
        const summary = res.per_assignee
          .map((p) => `${shortDisplayName(p.assignee_name)}: +${p.segment_count}đ`)
          .join(" · ");
        notify(
          "success",
          `Đã phân ${res.assigned_count} đoạn → ${summary}${res.skipped_done_segments > 0 ? ` (bảo vệ ${res.skipped_done_segments}đ đã làm)` : ""}.`,
        );
      }
    },
    onError: (err: Error) => notify("error", `Lỗi phân công đoạn: ${err.message}`),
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
      notify("success", `Đã tải "${created.name}" và xếp hàng xử lý.`);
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
      notify("error", err instanceof Error ? err.message : "Không thể chạy lại");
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
      await invalidateAssignmentQueries();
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
      await invalidateAssignmentQueries();
      await queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] });
      notify("success", `Đã xóa ${res.deleted_count} file đã chọn.`);
    },
    onError: (err: Error) => notify("error", `Lỗi xóa hàng loạt: ${err.message}`),
  });

  const isRebalancingExisting =
    assignMode === "rebalance" && existingActiveOwnerIds.length > 0;
  const canAssignByFile =
    selectedFiles.length > 0 &&
    selectedAssigneeIds.length > 0 &&
    !(effectiveParticipantIds.length >= 2 && selectedRemainingSegments === 0);
  const canAssignPool = selectedPoolIds.length > 0 && selectedAssigneeIds.length > 0;
  const dueAtIso = assignDueDate ? endOfDayVNToIso(assignDueDate) : null;

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      {/* Segment-First KPI Summary Row */}
      <div className="page-bar">
        <Space wrap size={8}>
          <Badge
            status={fileKpis.pendingFiles > 0 ? "processing" : "success"}
            text={
              <span style={{ fontSize: 13 }}>
                <strong className="mono">{fileKpis.totalSegments}</strong> đoạn cắt{" "}
                <span style={{ color: "var(--color-text-muted)" }}>
                  (<span className="mono">{allFiles.length}</span> file)
                </span>
              </span>
            }
          />
          <Tag
            color={fileKpis.unassignedSegments > 0 ? "warning" : "default"}
            style={{ marginInlineEnd: 0 }}
          >
            Chưa giao: <span className="mono">{fileKpis.unassignedSegments}đ</span>
          </Tag>
          <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
            Đang gán: <span className="mono">{fileKpis.assignedTodoSegments}đ</span>
          </Tag>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>
            Đã xong: <span className="mono">{fileKpis.doneSegments}đ</span>
          </Tag>
          {fileKpis.pendingFiles > 0 && (
            <Tag color="processing" style={{ marginInlineEnd: 0 }}>
              {fileKpis.pendingFiles} file đang xử lý
            </Tag>
          )}
        </Space>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            audioQuery.refetch();
            membersQuery.refetch();
            if (activeTab === "pool") poolQuery.refetch();
          }}
          loading={audioQuery.isFetching || poolQuery.isFetching}
        >
          Làm mới
        </Button>
      </div>

      {audioQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được API"
          description={(audioQuery.error as Error).message}
        />
      )}

      {/* Collapsible Ingest Card */}
      <Card
        size="small"
        style={{ borderColor: "var(--color-border)" }}
        styles={{ body: { padding: ingestCollapsed ? "0 16px" : "8px 16px 12px" } }}
        title="Nhập dữ liệu"
        extra={
          <Space size={10}>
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
              {ingestCollapsed ? "Mở" : "Thu gọn"}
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
                          <div style={{ fontWeight: 600, fontSize: 13 }}>
                            Kéo thả hoặc chọn file Audio / Video (WAV, MP3, M4A, MP4, MOV...)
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

      {/* Main Segment-First Workspace Card */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          {/* Shared Annotator Selection & Assignment Bar */}
          {activeTab !== "sync-log" && (
            <div className="assign-bar">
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
                  <TeamOutlined aria-hidden="true" style={{ color: "var(--color-primary)" }} />
                  <Typography.Text strong style={{ fontSize: 13 }}>
                    Phân đoạn cho Annotator:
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
                  {activeTab === "by-file" && (
                    <Segmented
                      value={assignMode}
                      onChange={(v) => setAssignMode(v as "rebalance" | "replace")}
                      options={[
                        { label: "San đều chưa làm", value: "rebalance" },
                        { label: "Thay thế", value: "replace" },
                      ]}
                    />
                  )}
                  <Input
                    type="date"
                    value={assignDueDate}
                    onChange={(e) => setAssignDueDate(e.target.value)}
                    style={{ width: 150 }}
                    aria-label="Hạn hoàn thành"
                  />
                  {activeTab === "by-file" ? (
                    <>
                      <Button
                        type="primary"
                        icon={<TeamOutlined />}
                        disabled={!canAssignByFile}
                        loading={assignSplitMutation.isPending}
                        onClick={() =>
                          assignSplitMutation.mutate({
                            audio_ids: selectedFiles.map((f) => f.id),
                            assignee_ids: selectedAssigneeIds,
                            mode: assignMode,
                            due_at: dueAtIso,
                          })
                        }
                      >
                        {isRebalancingExisting
                          ? `San đều đoạn (${effectiveParticipantIds.length} người)`
                          : effectiveParticipantIds.length >= 2
                            ? `Chia đều ${selectedRemainingSegments} đoạn (${effectiveParticipantIds.length} người)`
                            : selectedAssigneeSummary && selectedRemainingSegments > 0
                              ? `Giao ${selectedRemainingSegments} đoạn → ${selectedAssigneeSummary}`
                              : "Giao đoạn"}
                      </Button>
                      {selectedHasAssignments && (
                        <Popconfirm
                          title={`Gỡ các đoạn chưa làm của ${selectedFiles.length} file đã chọn?`}
                          okText="Gỡ đoạn"
                          cancelText="Đóng"
                          onConfirm={() =>
                            assignSplitMutation.mutate({
                              audio_ids: selectedFiles.map((f) => f.id),
                              assignee_ids: [],
                            })
                          }
                        >
                          <Button loading={assignSplitMutation.isPending}>
                            Hủy phân đoạn
                          </Button>
                        </Popconfirm>
                      )}
                    </>
                  ) : (
                    <>
                      <Button
                        type="primary"
                        icon={<TeamOutlined />}
                        disabled={!canAssignPool}
                        loading={assignSegmentsMutation.isPending}
                        onClick={() =>
                          assignSegmentsMutation.mutate({
                            segment_ids: selectedPoolIds,
                            assignee_ids: selectedAssigneeIds,
                            due_at: dueAtIso,
                          })
                        }
                      >
                        {selectedAssigneeIds.length >= 2
                          ? `Chia đều ${selectedPoolIds.length} đoạn (${selectedAssigneeIds.length} người)`
                          : `Giao ${selectedPoolIds.length} đoạn${selectedAssigneeSummary ? ` → ${selectedAssigneeSummary}` : ""}`}
                      </Button>
                      {selectedPoolHasAssigned && (
                        <Popconfirm
                          title={`Gỡ phân công ${selectedPoolIds.length} đoạn chưa làm đã chọn?`}
                          okText="Gỡ đoạn"
                          cancelText="Đóng"
                          onConfirm={() =>
                            assignSegmentsMutation.mutate({
                              segment_ids: selectedPoolIds,
                              assignee_ids: [],
                            })
                          }
                        >
                          <Button loading={assignSegmentsMutation.isPending}>
                            Gỡ đoạn ({selectedPoolIds.length})
                          </Button>
                        </Popconfirm>
                      )}
                    </>
                  )}
                </Space>
              </div>

              {/* Member Chips with deterministic annotator color & remaining segment count */}
              {activeMembers.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Chưa có thành viên trong project.{" "}
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: "auto" }}
                    onClick={() => navigate("/accounts")}
                  >
                    Phân tài khoản vào project tại Tài khoản &amp; Phân quyền
                  </Button>
                </Typography.Text>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  {activeMembers.map((m) => {
                    const orderIdx = selectedAssigneeIds.indexOf(m.user_id);
                    const isSelected = orderIdx !== -1;
                    const palette = getAnnotatorColor(m.user_id);
                    const remSegs = m.remaining_segments_count ?? 0;
                    const totalSegs = m.assigned_segments_count ?? 0;
                    const doneSegs = m.done_segments_count ?? 0;
                    return (
                      <Tooltip
                        key={m.user_id}
                        title={`${m.full_name || m.email} (${m.email}) · ${m.role} · Tổng ${totalSegs}đ (xong ${doneSegs}, còn ${remSegs})`}
                      >
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => toggleAssignee(m.user_id)}
                          className="chip-btn"
                          style={
                            isSelected
                              ? {
                                  background: palette.dot,
                                  borderColor: palette.dot,
                                  color: "#FFFFFF",
                                  fontWeight: 600,
                                }
                              : {
                                  background: "#FFFFFF",
                                  borderColor: palette.border,
                                  color: "var(--color-text)",
                                }
                          }
                        >
                          {isSelected ? (
                            <span
                              className="mono"
                              style={{
                                display: "inline-grid",
                                placeItems: "center",
                                minWidth: 18,
                                height: 18,
                                paddingInline: 4,
                                borderRadius: 999,
                                background: "rgba(255,255,255,0.28)",
                                fontSize: 10.5,
                                fontWeight: 700,
                              }}
                            >
                              #{orderIdx + 1}
                            </span>
                          ) : (
                            <span
                              className="annotator-dot"
                              style={{ background: palette.dot }}
                              aria-hidden="true"
                            />
                          )}
                          <span>{m.full_name || m.email.split("@")[0]}</span>
                          <span
                            className="mono"
                            style={{ fontSize: 11, opacity: isSelected ? 0.92 : 0.72 }}
                          >
                            còn {remSegs}đ
                          </span>
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              )}

              {/* Live Preview Line */}
              <Typography.Text
                role="status"
                aria-live="polite"
                type="secondary"
                style={{ fontSize: 12 }}
              >
                {activeTab === "by-file"
                  ? selectedFiles.length === 0
                    ? "Tích chọn file để san đều toàn bộ đoạn chưa làm, hoặc bấm mở rộng hàng để tích từng đoạn cắt cụ thể."
                    : selectedAssigneeIds.length === 0
                      ? `Đã chọn ${selectedFiles.length} file (${selectedRemainingSegments} đoạn chưa làm · ${selectedPreservedDoneSegments} đã làm). Chọn Annotator ở trên.`
                      : effectiveParticipantIds.length >= 2 && selectedRemainingSegments === 0
                        ? "Không còn đoạn chưa làm nào để san đều."
                        : `${
                            isRebalancingExisting
                              ? `San đều ${selectedRemainingSegments}đ chưa làm (giữ ${selectedPreservedDoneSegments}đ đã làm)`
                              : `Phân bổ ${selectedRemainingSegments}đ`
                          }: ${splitPreview.map((p) => `${p.name}: ${p.count}đ`).join(" · ")}`
                  : selectedPoolIds.length === 0
                    ? "Tích chọn các đoạn cắt bên dưới để giao lẻ hoặc chia đều liên tiếp cho Annotator."
                    : selectedAssigneeIds.length === 0
                      ? `Đã chọn ${selectedPoolIds.length} đoạn. Hãy bấm chọn 1 hoặc nhiều Annotator ở trên.`
                      : `Xem trước (${selectedPoolIds.length} đoạn): ${selectedPoolPreview
                          .map((p) => `${p.name}: +${p.count}đ`)
                          .join(" · ")}`}
              </Typography.Text>
            </div>
          )}

          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as typeof activeTab)}
            items={[
              {
                key: "by-file",
                label: `Theo File & Phân bổ đoạn (${allFiles.length} file · ${fileKpis.totalSegments}đ)`,
                children: (
                  <Space direction="vertical" size={12} style={{ width: "100%" }}>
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
                          value={statusFilter}
                          onChange={(v) => setStatusFilter(v as typeof statusFilter)}
                          options={[
                            { label: `Tất cả (${allFiles.length})`, value: "all" },
                            { label: `Đang chạy (${fileKpis.pendingFiles})`, value: "pending" },
                            { label: `Còn đoạn chưa giao`, value: "unassigned" },
                            { label: `Đã có phân đoạn (${fileKpis.assignedFiles})`, value: "assigned" },
                            { label: `Lỗi (${fileKpis.failedFiles})`, value: "failed" },
                          ]}
                        />
                        <Input
                          allowClear
                          prefix={<SearchOutlined aria-hidden="true" />}
                          placeholder="Tìm tên file..."
                          aria-label="Tìm tên file"
                          value={searchText}
                          onChange={(e) => setSearchText(e.target.value)}
                          style={{ width: 210 }}
                        />
                      </Space>
                      {selectedAudioKeys.length > 0 && (
                        <Popconfirm
                          title={`Xóa ${selectedAudioKeys.length} file đã chọn?`}
                          description="File gốc Drop-zone / MinIO được giữ nguyên."
                          okText="Xóa"
                          cancelText="Hủy"
                          okButtonProps={{ danger: true, loading: batchDeleteMutation.isPending }}
                          onConfirm={() =>
                            batchDeleteMutation.mutate(selectedAudioKeys.map((k) => String(k)))
                          }
                        >
                          <Button
                            danger
                            icon={<DeleteOutlined />}
                            loading={batchDeleteMutation.isPending}
                          >
                            Xóa đã chọn ({selectedAudioKeys.length})
                          </Button>
                        </Popconfirm>
                      )}
                    </div>

                    <Table
                      size="middle"
                      loading={audioQuery.isLoading}
                      rowKey="id"
                      dataSource={filteredFiles}
                      scroll={{ x: 940 }}
                      rowSelection={{
                        type: "checkbox",
                        selectedRowKeys: selectedAudioKeys,
                        onChange: setSelectedAudioKeys,
                      }}
                      expandable={{
                        expandedRowKeys: expandedAudioKeys,
                        onExpandedRowsChange: (keys) => setExpandedAudioKeys([...keys]),
                        rowExpandable: (record) => (record.segment_count ?? 0) > 0,
                        expandedRowRender: (record) => (
                          <FileSegmentsExpandPanel
                            audioId={record.id}
                            selectedAssigneeIds={selectedAssigneeIds}
                            selectedAssigneeSummary={selectedAssigneeSummary}
                            assigning={assignSegmentsMutation.isPending}
                            onAssignSegments={(segmentIds, assigneeIds) =>
                              assignSegmentsMutation.mutate({
                                segment_ids: segmentIds,
                                assignee_ids: assigneeIds,
                                due_at: dueAtIso,
                              })
                            }
                          />
                        ),
                      }}
                      pagination={{ pageSize: 10 }}
                      locale={{
                        emptyText:
                          "Chưa có file nào khớp bộ lọc. Mở khung Nhập dữ liệu ở trên để thêm audio/video.",
                      }}
                      columns={[
                        {
                          title: "File",
                          key: "file",
                          width: 230,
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
                                  fontSize: 11.5,
                                  color: "var(--color-text-muted)",
                                  marginTop: 2,
                                }}
                              >
                                {SOURCE_SHORT[row.source] ?? row.source} ·{" "}
                                {row.media_kind === "video" ? "Video" : "Audio"}
                                {row.duration_s ? ` · ${row.duration_s.toFixed(1)}s` : ""}
                                {" · "}
                                <strong className="mono" style={{ color: "var(--color-text)" }}>
                                  {row.segment_count ?? 0} đoạn
                                </strong>
                              </div>
                            </div>
                          ),
                        },
                        {
                          title: "Tiến trình Pipeline",
                          key: "jobs",
                          width: 245,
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
                          title: "Phân bổ đoạn cắt (bấm để mở chi tiết)",
                          key: "allocation",
                          width: 295,
                          render: (_, row) => (
                            <SegmentAllocationBar
                              totalSegments={row.segment_count ?? 0}
                              assignments={row.assignments ?? []}
                              unassignedCount={row.unassigned_segment_count ?? 0}
                              onInspect={
                                (row.segment_count ?? 0) > 0
                                  ? () => toggleExpandAudio(row.id)
                                  : undefined
                              }
                            />
                          ),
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
                key: "pool",
                label: `Danh sách đoạn (${poolQuery.data?.total ?? fileKpis.totalSegments})`,
                children: (
                  <Space direction="vertical" size={12} style={{ width: "100%" }}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 8,
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <Space wrap size={8}>
                        <Select
                          aria-label="Lọc theo file audio"
                          value={poolAudioFilter}
                          onChange={(v) => {
                            setPoolAudioFilter(v);
                            setSelectedPoolSegKeys([]);
                          }}
                          style={{ width: 215 }}
                          showSearch
                          optionFilterProp="label"
                          options={[
                            { value: "all", label: "Tất cả file" },
                            ...allFiles.map((f) => ({
                              value: f.id,
                              label: `${f.name} (${f.segment_count ?? 0}đ)`,
                            })),
                          ]}
                        />
                        <Select
                          aria-label="Lọc theo người phụ trách"
                          value={poolAssigneeFilter}
                          onChange={(v) => {
                            setPoolAssigneeFilter(v);
                            setSelectedPoolSegKeys([]);
                          }}
                          style={{ width: 175 }}
                          options={[
                            { value: "all", label: "Mọi người phụ trách" },
                            { value: "unassigned", label: "Chưa giao" },
                            ...activeMembers.map((m) => ({
                              value: m.user_id,
                              label: m.full_name || m.email,
                            })),
                          ]}
                        />
                        <Select
                          aria-label="Lọc theo mức ưu tiên"
                          value={poolPriorityFilter}
                          onChange={setPoolPriorityFilter}
                          style={{ width: 130 }}
                          options={[
                            { value: "all", label: "Mọi ưu tiên" },
                            { value: "red", label: "Đỏ" },
                            { value: "yellow", label: "Vàng" },
                            { value: "green", label: "Xanh" },
                          ]}
                        />
                        <Segmented
                          value={poolWorkState}
                          onChange={(v) => setPoolWorkState(v as typeof poolWorkState)}
                          options={[
                            { label: "Tất cả", value: "all" },
                            { label: "Chưa làm", value: "todo" },
                            { label: "Đã làm", value: "done" },
                          ]}
                        />
                        <Input
                          allowClear
                          prefix={<SearchOutlined aria-hidden="true" />}
                          placeholder="Tìm ASR / tên file..."
                          aria-label="Tìm đoạn theo nội dung ASR hoặc tên file"
                          value={poolSearch}
                          onChange={(e) => setPoolSearch(e.target.value)}
                          style={{ width: 200 }}
                        />
                      </Space>

                      <Space size={6}>
                        <Button
                          size="small"
                          type="link"
                          onClick={() =>
                            setSelectedPoolSegKeys(
                              poolItems
                                .filter((item) => !item.is_done && !item.assignee_id)
                                .map((item) => item.id),
                            )
                          }
                        >
                          Chọn tất cả chưa giao
                        </Button>
                        {selectedPoolIds.length > 0 && (
                          <Button
                            size="small"
                            type="link"
                            onClick={() => setSelectedPoolSegKeys([])}
                          >
                            Bỏ chọn ({selectedPoolIds.length})
                          </Button>
                        )}
                      </Space>
                    </div>

                    <Table
                      size="small"
                      loading={poolQuery.isLoading}
                      rowKey="id"
                      dataSource={poolItems}
                      scroll={{ x: 920 }}
                      pagination={{ pageSize: 20 }}
                      locale={{ emptyText: "Không có đoạn cắt nào khớp bộ lọc." }}
                      rowSelection={{
                        selectedRowKeys: selectedPoolSegKeys,
                        onChange: setSelectedPoolSegKeys,
                        getCheckboxProps: (record) => ({
                          disabled: Boolean(record.is_done),
                          title: record.is_done ? "Đoạn đã làm — được bảo vệ" : undefined,
                        }),
                      }}
                      columns={[
                        {
                          title: "Đoạn & File",
                          key: "seg_file",
                          width: 225,
                          render: (_, row) => (
                            <div>
                              <Space size={6}>
                                <span className="mono" style={{ fontWeight: 700, color: "var(--color-primary-hover)" }}>
                                  #{row.seg_index}
                                </span>
                                <span className="mono" style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                                  / {row.audio_segment_count}
                                </span>
                              </Space>
                              <div
                                className="mono"
                                style={{
                                  fontSize: 12,
                                  color: "var(--color-text-muted)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  maxWidth: 200,
                                }}
                                title={row.audio_name}
                              >
                                {row.audio_name}
                              </div>
                            </div>
                          ),
                        },
                        {
                          title: "Mốc thời gian",
                          key: "range",
                          width: 155,
                          render: (_, row) => (
                            <span className="mono" style={{ fontSize: 12 }}>
                              {formatMs(row.start_ms)}–{formatMs(row.end_ms)}{" "}
                              <span style={{ color: "var(--color-text-muted)" }}>
                                ({row.duration_s.toFixed(1)}s)
                              </span>
                            </span>
                          ),
                        },
                        {
                          title: "Ưu tiên",
                          dataIndex: "priority",
                          key: "priority",
                          width: 82,
                          render: (p: string) => {
                            const meta = PRIORITY_META[p] ?? {
                              label: p,
                              dotClass: "priority-dot--yellow",
                            };
                            return (
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
                                <span className={`priority-dot ${meta.dotClass}`} aria-hidden="true" />
                                <span>{meta.label}</span>
                              </span>
                            );
                          },
                        },
                        {
                          title: "Transcript ASR",
                          dataIndex: "asr_text",
                          key: "asr_text",
                          render: (val?: string | null) =>
                            val ? (
                              <Typography.Text
                                ellipsis={{ tooltip: val }}
                                style={{ maxWidth: 320, fontSize: 12.5 }}
                              >
                                {val}
                              </Typography.Text>
                            ) : (
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                (Chưa có ASR)
                              </Typography.Text>
                            ),
                        },
                        {
                          title: "Trạng thái",
                          key: "is_done",
                          width: 98,
                          render: (_, row) =>
                            row.is_done ? (
                              <Tag color="success" icon={<LockOutlined />} style={{ marginInlineEnd: 0 }}>
                                Đã làm
                              </Tag>
                            ) : (
                              <Tag style={{ marginInlineEnd: 0 }}>Chưa làm</Tag>
                            ),
                        },
                        {
                          title: "Phụ trách",
                          key: "assignee",
                          width: 145,
                          render: (_, row) => {
                            if (!row.assignee_id) {
                              return <Tag style={{ marginInlineEnd: 0 }}>Chưa giao</Tag>;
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
                          title: "",
                          key: "open",
                          width: 78,
                          align: "right",
                          fixed: "right",
                          render: (_, row) => (
                            <Button
                              size="small"
                              type="link"
                              icon={<AudioOutlined />}
                              style={{ paddingInline: 4 }}
                              onClick={() => navigate(`/editor/${row.audio_id}`)}
                            >
                              Editor
                            </Button>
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
                    locale={{
                      emptyText: "Chưa có đợt quét Drop-zone hoặc MinIO nào trong phiên này.",
                    }}
                    columns={[
                      {
                        title: "Lúc (GMT+7)",
                        dataIndex: "at",
                        key: "at",
                        width: 110,
                        render: (v: string) => <span className="mono">{v}</span>,
                      },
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
                            {row.response.skipped_duplicate} · bỏ qua{" "}
                            {row.response.skipped_unsupported}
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
        </Space>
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
