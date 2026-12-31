import {
  AudioOutlined,
  BookOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  EyeOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  InboxOutlined,
  LoadingOutlined,
  LockOutlined,
  MinusCircleOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
  TeamOutlined,
  UpOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AutoComplete,
  Badge,
  Button,
  Card,
  Checkbox,
  Divider,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useEffect, useMemo, useRef, useState, type Key } from "react";
import { useNavigate } from "react-router-dom";

import { ApiError, apiFetch, apiUploadFormData } from "../api/client";
import type { components } from "../api/schema";
import { AudioDetailDrawer, type AudioFileDetail } from "../components/AudioDetailDrawer";
import {
  FileSegmentsExpandPanel,
  SegmentAllocationBar,
} from "../components/SegmentAllocationBar";
import { useAuth } from "../context/RolePreviewContext";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";
import { endOfDayVNToIso } from "../utils/datetime";
import {
  extractFilesFromDrop,
  extractFilesFromInput,
  parseIndexSelection,
  type DroppedMediaItem,
} from "../utils/folderUpload";

type DeleteAudioResponse = components["schemas"]["DeleteAudioResponse"];
type BatchDeleteAudioResponse = components["schemas"]["BatchDeleteAudioResponse"];
type BatchAssignSplitResponse = components["schemas"]["BatchAssignSplitResponse"];
type BatchAssignSegmentsResponse = components["schemas"]["BatchAssignSegmentsResponse"];
type ProjectSegmentPoolResponse = components["schemas"]["ProjectSegmentPoolResponse"];
type ProjectMember = components["schemas"]["ProjectMemberResponse"];
type AssignFolderResponse = components["schemas"]["AssignFolderResponse"];
type RenameFolderResponse = components["schemas"]["RenameFolderResponse"];
type RetryFailedPipelineResponse = components["schemas"]["RetryFailedPipelineResponse"];
type AudioFilePageResponse = components["schemas"]["AudioFilePageResponse"];
type AudioFileIdsResponse = components["schemas"]["AudioFileIdsResponse"];

type UploadErrorItem = {
  name: string;
  reason: string;
  isDuplicate: boolean;
  retryItem?: DroppedMediaItem;
};

type UploadQueueState = {
  active: boolean;
  paused: boolean;
  cancelled: boolean;
  done: number;
  succeeded: number;
  failed: number;
  duplicates: number;
  skippedUnsupported: number;
  total: number;
  activeConcurrency: number;
  currentName: string;
  showErrors: boolean;
  errors: UploadErrorItem[];
};

const MAX_UPLOAD_CONCURRENCY = 3;
const RETRY_BACKOFF_MS = [600, 1500, 3500];
const UI_FLUSH_INTERVAL_MS = 250;
const UPLOAD_REFRESH_EVERY = 25;
const UPLOAD_REFRESH_MIN_MS = 4000;
const MODAL_PAGE_SIZE = 50;
const BATCH_MUTATION_CHUNK_SIZE = 500;
const MAX_INLINE_FOLDER_PILLS = 8;
const RETRYABLE_HTTP_STATUS = new Set([429, 502, 503, 504]);
const THROTTLE_HTTP_STATUS = new Set([429, 503, 504]);

function chunkArray<T>(items: T[], size: number = BATCH_MUTATION_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function isRetryableUploadError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return RETRYABLE_HTTP_STATUS.has(err.status);
  }
  // Network/fetch failure without HTTP status is transient and safe to retry.
  return true;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ACCEPTED_EXTENSIONS =
  ".wav,.mp3,.m4a,.flac,.ogg,.opus,.aac,.wma,.amr,.aiff,.mp4,.mov,.mkv,.webm,.avi,.m4v,.ts,.3gp,.json,.ctm,.srt";
const ACCEPTED_EXT_SET = new Set(ACCEPTED_EXTENSIONS.split(",").map((s) => s.toLowerCase()));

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

export default function FilesAndAssignPage() {
  const { activeProjectId, notify } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<"by-file" | "pool">("by-file");
  const [ingestCollapsed, setIngestCollapsed] = useState(false);
  const [consentOk, setConsentOk] = useState(true);
  const [instructionOpen, setInstructionOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [scanningCount, setScanningCount] = useState<number | null>(null);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueState | null>(null);
  const [batchOpProgress, setBatchOpProgress] = useState<{
    label: string;
    done: number;
    total: number;
  } | null>(null);
  const uploadPausedRef = useRef(false);
  const uploadCancelledRef = useRef(false);
  const uploadErrorsRef = useRef<UploadErrorItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, [ingestCollapsed]);

  // By-file filters, server-side pagination, folder grouping & selection
  const [folderFilter, setFolderFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "pending" | "unassigned" | "assigned" | "failed"
  >("all");
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filePage, setFilePage] = useState(1);
  const [filePageSize, setFilePageSize] = useState(15);
  const [selectedAudioKeys, setSelectedAudioKeys] = useState<Key[]>([]);
  const [expandedAudioKeys, setExpandedAudioKeys] = useState<Key[]>([]);
  const [selectingAllIds, setSelectingAllIds] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupTargetName, setGroupTargetName] = useState("");
  const [modalSelectedIds, setModalSelectedIds] = useState<string[]>([]);
  const [modalIndexInput, setModalIndexInput] = useState("");
  const [modalSearch, setModalSearch] = useState("");
  const [debouncedModalSearch, setDebouncedModalSearch] = useState("");
  const [modalPage, setModalPage] = useState(1);
  const [modalBusy, setModalBusy] = useState(false);
  const [renameTargetFolder, setRenameTargetFolder] = useState<string | null>(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const selectedFilesCacheRef = useRef<Map<string, AudioFileDetail>>(new Map());

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedModalSearch(modalSearch.trim()), 250);
    return () => clearTimeout(t);
  }, [modalSearch]);

  useEffect(() => {
    setFilePage(1);
  }, [folderFilter, statusFilter, debouncedSearch, activeProjectId]);

  useEffect(() => {
    setModalPage(1);
  }, [debouncedModalSearch, groupModalOpen]);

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

  const pageQueryParams = useMemo(() => {
    const p = new URLSearchParams();
    if (folderFilter !== "all") p.set("folder_name", folderFilter);
    if (statusFilter !== "all") p.set("status", statusFilter);
    if (debouncedSearch) p.set("q", debouncedSearch);
    p.set("limit", String(filePageSize));
    p.set("offset", String((filePage - 1) * filePageSize));
    return p.toString();
  }, [folderFilter, statusFilter, debouncedSearch, filePage, filePageSize]);

  const audioPageQuery = useQuery<AudioFilePageResponse>({
    queryKey: ["project-audio-page", activeProjectId, pageQueryParams],
    queryFn: () =>
      apiFetch<AudioFilePageResponse>(
        `/projects/${activeProjectId}/audio/page?${pageQueryParams}`,
      ),
    enabled: Boolean(activeProjectId),
    placeholderData: (prev) => prev,
    refetchInterval: (query) => {
      const kpis = query.state.data?.kpis;
      if (!kpis?.has_active_jobs) return false;
      return kpis.total_files > 500 ? 5000 : 4000;
    },
    retry: 1,
  });

  const modalQueryParams = useMemo(() => {
    const p = new URLSearchParams();
    if (debouncedModalSearch) p.set("q", debouncedModalSearch);
    p.set("limit", String(MODAL_PAGE_SIZE));
    p.set("offset", String((modalPage - 1) * MODAL_PAGE_SIZE));
    return p.toString();
  }, [debouncedModalSearch, modalPage]);

  const modalPageQuery = useQuery<AudioFilePageResponse>({
    queryKey: ["project-audio-modal", activeProjectId, modalQueryParams],
    queryFn: () =>
      apiFetch<AudioFilePageResponse>(
        `/projects/${activeProjectId}/audio/page?${modalQueryParams}`,
      ),
    enabled: Boolean(activeProjectId && groupModalOpen),
    placeholderData: (prev) => prev,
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

  const pageItems = useMemo(() => audioPageQuery.data?.items ?? [], [audioPageQuery.data?.items]);
  const pageTotal = audioPageQuery.data?.total ?? 0;
  const serverFolders = useMemo(
    () => audioPageQuery.data?.folders ?? [],
    [audioPageQuery.data?.folders],
  );
  const namedFolders = useMemo(
    () => serverFolders.filter((f) => Boolean(f.name)),
    [serverFolders],
  );
  const ungroupedSummary = useMemo(
    () => serverFolders.find((f) => !f.name) ?? null,
    [serverFolders],
  );
  const existingFolderNames = useMemo(
    () => namedFolders.map((f) => f.name as string),
    [namedFolders],
  );

  const fileKpis = useMemo(() => {
    const k = audioPageQuery.data?.kpis;
    return {
      totalFiles: k?.total_files ?? 0,
      totalSegments: k?.total_segments ?? 0,
      unassignedSegments: k?.unassigned_segments ?? 0,
      doneSegments: k?.done_segments ?? 0,
      assignedTodoSegments: k?.assigned_todo_segments ?? 0,
      pendingFiles: k?.pending_files ?? 0,
      failedFiles: k?.failed_files ?? 0,
      unassignedFiles: k?.unassigned_files ?? 0,
      assignedFiles: k?.assigned_files ?? 0,
    };
  }, [audioPageQuery.data?.kpis]);

  useEffect(() => {
    const cache = selectedFilesCacheRef.current;
    for (const row of pageItems) {
      cache.set(row.id, row);
    }
  }, [pageItems]);

  const selectedFiles = useMemo(() => {
    const out: AudioFileDetail[] = [];
    const cache = selectedFilesCacheRef.current;
    for (const k of selectedAudioKeys) {
      const f = cache.get(String(k));
      if (f) out.push(f);
    }
    return out;
  }, [selectedAudioKeys, pageItems]);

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
    () =>
      detailAudioId
        ? pageItems.find((f) => f.id === detailAudioId) ??
          selectedFilesCacheRef.current.get(detailAudioId) ??
          null
        : null,
    [pageItems, detailAudioId],
  );

  const invalidateAssignmentQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["project-audio-page", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio-modal", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-segments", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["audio-segments"] }),
      queryClient.invalidateQueries({ queryKey: ["project-members", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["my-queue"] }),
    ]);
  };

  const setFolderMutation = useMutation({
    mutationFn: async (payload: { audio_ids: string[]; folder_name: string | null }) => {
      const chunks = chunkArray(payload.audio_ids, BATCH_MUTATION_CHUNK_SIZE);
      let updatedCount = 0;
      const updatedIds: string[] = [];
      if (chunks.length > 1) {
        setBatchOpProgress({
          label: payload.folder_name ? `Đang gộp vào "${payload.folder_name}"` : "Đang gỡ thư mục",
          done: 0,
          total: payload.audio_ids.length,
        });
      }
      try {
        for (const chunk of chunks) {
          const res = await apiFetch<AssignFolderResponse>(
            `/projects/${activeProjectId}/audio:set-folder`,
            {
              method: "POST",
              body: JSON.stringify({ audio_ids: chunk, folder_name: payload.folder_name }),
            },
          );
          updatedCount += res.updated_count;
          updatedIds.push(...(res.audio_ids ?? []));
          if (chunks.length > 1) {
            setBatchOpProgress((prev) =>
              prev ? { ...prev, done: Math.min(prev.total, prev.done + chunk.length) } : prev,
            );
          }
        }
      } finally {
        setBatchOpProgress(null);
      }
      return {
        updated_count: updatedCount,
        folder_name: payload.folder_name,
        audio_ids: updatedIds,
      };
    },
    onSuccess: async (res) => {
      await invalidateAssignmentQueries();
      setGroupModalOpen(false);
      setGroupTargetName("");
      setModalSelectedIds([]);
      setModalIndexInput("");
      setModalSearch("");
      setSelectedAudioKeys([]);
      if (res.folder_name) {
        notify("success", `Đã gộp ${res.updated_count} file vào thư mục "${res.folder_name}".`);
      } else {
        notify("success", `Đã đưa ${res.updated_count} file ra khỏi thư mục.`);
      }
    },
    onError: (err: Error) => notify("error", `Lỗi gộp thư mục: ${err.message}`),
  });

  const renameFolderMutation = useMutation({
    mutationFn: (payload: { old_name: string; new_name: string | null }) =>
      apiFetch<RenameFolderResponse>(`/projects/${activeProjectId}/folders:rename`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: async (res) => {
      await invalidateAssignmentQueries();
      if (folderFilter === res.old_name) {
        setFolderFilter(res.new_name ?? "all");
      }
      setRenameTargetFolder(null);
      setRenameFolderName("");
      if (res.new_name) {
        notify(
          "success",
          `Đã đổi tên thư mục "${res.old_name}" → "${res.new_name}" (${res.updated_count} file).`,
        );
      } else {
        notify(
          "success",
          `Đã gỡ nhóm "${res.old_name}" (${res.updated_count} file được chuyển ra ngoài).`,
        );
      }
    },
    onError: (err: Error) => notify("error", `Lỗi đổi tên thư mục: ${err.message}`),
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

  const uploadMediaBatch = async (
    items: DroppedMediaItem[],
    opts?: { preSkipped?: number },
  ) => {
    if (items.length === 0) return;
    const supported: DroppedMediaItem[] = [];
    let skipped = opts?.preSkipped ?? 0;
    for (const it of items) {
      const name = it.file.name;
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
      if (it.file.size === 0 || name.startsWith(".") || !ACCEPTED_EXT_SET.has(ext)) {
        skipped += 1;
        continue;
      }
      supported.push(it);
    }
    if (supported.length === 0) {
      notify("warning", `Không có file media hợp lệ nào (bỏ qua ${skipped} file không hỗ trợ).`);
      return;
    }

    uploadPausedRef.current = false;
    uploadCancelledRef.current = false;
    uploadErrorsRef.current = [];

    const total = supported.length;
    // Mutable slot array so each File handle is released immediately after upload for GC.
    const slots: Array<DroppedMediaItem | null> = supported;
    let done = 0;
    let succeeded = 0;
    let failed = 0;
    let duplicates = 0;
    let cursor = 0;
    let currentName = supported[0].file.name;
    let activeConcurrency = Math.min(MAX_UPLOAD_CONCURRENCY, total);
    let runningWorkers = 0;
    let consecutiveOk = 0;
    let lastRefreshAt = Date.now();
    let lastRefreshDone = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let lastFlushAt = 0;

    const flushUiNow = (forceActive = true, showErrors = false) => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      lastFlushAt = Date.now();
      setUploadQueue({
        active: forceActive,
        paused: uploadPausedRef.current,
        cancelled: uploadCancelledRef.current,
        done,
        succeeded,
        failed,
        duplicates,
        skippedUnsupported: skipped,
        total,
        activeConcurrency,
        currentName,
        showErrors,
        errors: uploadErrorsRef.current.slice(),
      });
    };

    const scheduleUiFlush = () => {
      const elapsed = Date.now() - lastFlushAt;
      if (elapsed >= UI_FLUSH_INTERVAL_MS) {
        flushUiNow(true, false);
        return;
      }
      if (flushTimer === null) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          flushUiNow(true, false);
        }, Math.max(0, UI_FLUSH_INTERVAL_MS - elapsed));
      }
    };

    flushUiNow(true, false);

    const uploadOneWithRetry = async (item: DroppedMediaItem): Promise<void> => {
      for (let attempt = 0; attempt <= RETRY_BACKOFF_MS.length; attempt += 1) {
        if (uploadCancelledRef.current) return;
        const formData = new FormData();
        formData.append("file", item.file);
        formData.append("consent_ok", String(consentOk));
        if (item.folderName) {
          formData.append("folder_name", item.folderName);
        }
        try {
          await apiUploadFormData<AudioFileDetail>(
            `/projects/${activeProjectId}/audio`,
            formData,
          );
          consecutiveOk += 1;
          if (consecutiveOk >= 10 && activeConcurrency < MAX_UPLOAD_CONCURRENCY) {
            activeConcurrency += 1;
            consecutiveOk = 0;
          }
          return;
        } catch (err) {
          const statusCode = err instanceof ApiError ? err.status : 0;
          const isDup = statusCode === 409;
          if (THROTTLE_HTTP_STATUS.has(statusCode)) {
            activeConcurrency = Math.max(1, activeConcurrency - 1);
            consecutiveOk = 0;
          }
          if (isDup || !isRetryableUploadError(err) || attempt >= RETRY_BACKOFF_MS.length) {
            throw err;
          }
          await waitMs(RETRY_BACKOFF_MS[attempt]);
        }
      }
    };

    const worker = async () => {
      while (true) {
        while (
          !uploadCancelledRef.current &&
          (uploadPausedRef.current || runningWorkers >= activeConcurrency)
        ) {
          await waitMs(120);
        }
        if (uploadCancelledRef.current) return;
        const myIdx = cursor;
        if (myIdx >= total) return;
        cursor += 1;
        const item = slots[myIdx];
        if (!item) continue;
        runningWorkers += 1;
        currentName = item.file.name;
        scheduleUiFlush();
        let keepForRetry = false;
        try {
          await uploadOneWithRetry(item);
          if (uploadCancelledRef.current) return;
          succeeded += 1;
        } catch (err) {
          if (uploadCancelledRef.current) return;
          const isDup = err instanceof ApiError && err.status === 409;
          const reason = err instanceof Error ? err.message : "Upload thất bại";
          if (isDup) {
            duplicates += 1;
            uploadErrorsRef.current.push({ name: item.file.name, reason, isDuplicate: true });
          } else {
            failed += 1;
            keepForRetry = true;
            uploadErrorsRef.current.push({
              name: item.file.name,
              reason,
              isDuplicate: false,
              retryItem: item,
            });
          }
        } finally {
          if (!keepForRetry) {
            slots[myIdx] = null;
          }
          runningWorkers = Math.max(0, runningWorkers - 1);
          if (!uploadCancelledRef.current) {
            done += 1;
            scheduleUiFlush();
            const now = Date.now();
            if (
              done - lastRefreshDone >= UPLOAD_REFRESH_EVERY &&
              now - lastRefreshAt >= UPLOAD_REFRESH_MIN_MS
            ) {
              lastRefreshDone = done;
              lastRefreshAt = now;
              void queryClient.invalidateQueries({
                queryKey: ["project-audio-page", activeProjectId],
              });
            }
          }
        }
      }
    };

    const maxWorkers = Math.min(MAX_UPLOAD_CONCURRENCY, total);
    await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["project-audio-page", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio-modal", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] }),
    ]);

    const cancelled = uploadCancelledRef.current;
    const hasErrors = failed > 0 || duplicates > 0;
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (hasErrors || cancelled) {
      currentName = "";
      flushUiNow(false, failed > 0);
    } else {
      setUploadQueue(null);
    }

    const parts: string[] = [];
    if (duplicates > 0) parts.push(`${duplicates} trùng`);
    if (failed > 0) parts.push(`${failed} lỗi`);
    if (skipped > 0) parts.push(`bỏ qua ${skipped} file không hỗ trợ`);
    const suffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
    if (cancelled) {
      notify("warning", `Đã hủy hàng đợi sau khi tải ${succeeded}/${total} file${suffix}.`);
    } else if (failed > 0 && succeeded === 0) {
      notify("error", `Tải lên thất bại ${failed}/${total} file${suffix}. Xem chi tiết ở khung Thêm file.`);
    } else if (succeeded > 0) {
      notify("success", `Đã tải ${succeeded}/${total} file${suffix}.`);
    } else if (duplicates > 0) {
      notify("info", `Tất cả ${duplicates} file đều đã tồn tại (trùng SHA-256).`);
    }
  };

  const handleTogglePauseUpload = () => {
    uploadPausedRef.current = !uploadPausedRef.current;
    setUploadQueue((prev) =>
      prev ? { ...prev, paused: uploadPausedRef.current } : prev,
    );
  };

  const handleCancelUpload = () => {
    uploadCancelledRef.current = true;
    uploadPausedRef.current = false;
    setUploadQueue((prev) =>
      prev ? { ...prev, cancelled: true, paused: false } : prev,
    );
  };

  const handleRetryFailedUploads = async () => {
    if (!uploadQueue || uploadQueue.active) return;
    const retryItems = uploadQueue.errors
      .map((e) => e.retryItem)
      .filter((x): x is DroppedMediaItem => Boolean(x));
    if (retryItems.length === 0) return;
    await uploadMediaBatch(retryItems);
  };

  const fetchMatchingAudioIds = async (opts: {
    folder_name?: string;
    status?: string;
    q?: string;
  }): Promise<string[]> => {
    const p = new URLSearchParams();
    if (opts.folder_name && opts.folder_name !== "all") p.set("folder_name", opts.folder_name);
    if (opts.status && opts.status !== "all") p.set("status", opts.status);
    if (opts.q?.trim()) p.set("q", opts.q.trim());
    const res = await apiFetch<AudioFileIdsResponse>(
      `/projects/${activeProjectId}/audio/ids?${p.toString()}`,
    );
    return res.audio_ids ?? [];
  };

  const handleSelectAllMatchingFiles = async (forceCheck?: boolean) => {
    if (pageTotal === 0) return;
    const shouldClear =
      forceCheck === false ||
      (forceCheck === undefined &&
        pageTotal > 0 &&
        selectedAudioKeys.length >= pageTotal &&
        pageItems.every((f) => selectedAudioKeys.map(String).includes(f.id)));
    if (shouldClear) {
      setSelectedAudioKeys([]);
      return;
    }
    setSelectingAllIds(true);
    try {
      const ids = await fetchMatchingAudioIds({
        folder_name: folderFilter,
        status: statusFilter,
        q: debouncedSearch,
      });
      setSelectedAudioKeys(ids);
      notify("info", `Đã chọn ${ids.length} file khớp bộ lọc (mọi trang).`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Không thể tải danh sách ID file.");
    } finally {
      setSelectingAllIds(false);
    }
  };

  const openGroupFolderModal = () => {
    setModalSelectedIds(selectedAudioKeys.map(String));
    setGroupTargetName("");
    setModalIndexInput("");
    setModalSearch("");
    setDebouncedModalSearch("");
    setModalPage(1);
    setGroupModalOpen(true);
  };

  const applyModalIndexSelection = async () => {
    const modalTotal = modalPageQuery.data?.total ?? fileKpis.totalFiles;
    const indices = parseIndexSelection(modalIndexInput, modalTotal);
    if (indices.length === 0) {
      notify(
        "warning",
        `Nhập STT hợp lệ từ 1 đến ${modalTotal} (ví dụ: 1-50, 80).`,
      );
      return;
    }
    setModalBusy(true);
    try {
      const allIds = await fetchMatchingAudioIds({ q: debouncedModalSearch });
      const picked = indices
        .map((n) => allIds[n - 1])
        .filter((id): id is string => Boolean(id));
      setModalSelectedIds(picked);
      notify("info", `Đã chọn ${picked.length} file theo STT.`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Không thể chọn theo STT.");
    } finally {
      setModalBusy(false);
    }
  };

  const handleModalSelectAll = async () => {
    setModalBusy(true);
    try {
      const allIds = await fetchMatchingAudioIds({ q: debouncedModalSearch });
      setModalSelectedIds(allIds);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Không thể chọn tất cả.");
    } finally {
      setModalBusy(false);
    }
  };

  const handleRerunStep = async (audioId: string, step: string) => {
    setRerunningStep(`${audioId}:${step}`);
    try {
      await apiFetch<AudioFileDetail>(`/audio/${audioId}/pipeline:rerun?step=${step}`, {
        method: "POST",
      });
      notify("info", `Đã xếp hàng chạy lại từ bước "${STEP_SHORT[step] ?? step}".`);
      await invalidateAssignmentQueries();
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
      selectedFilesCacheRef.current.delete(res.id);
      setSelectedAudioKeys((prev) => prev.filter((k) => String(k) !== res.id));
      if (detailAudioId === res.id) setDetailAudioId(null);
      await invalidateAssignmentQueries();
      await queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] });
      notify("success", `Đã xóa file "${res.name}".`);
    },
    onError: (err: Error) => notify("error", `Không thể xóa file: ${err.message}`),
    onSettled: () => setDeletingId(null),
  });

  const batchDeleteMutation = useMutation({
    mutationFn: async (audioIds: string[]) => {
      const chunks = chunkArray(audioIds, BATCH_MUTATION_CHUNK_SIZE);
      let deletedCount = 0;
      const deletedIds: string[] = [];
      if (chunks.length > 1) {
        setBatchOpProgress({
          label: "Đang xóa hàng loạt",
          done: 0,
          total: audioIds.length,
        });
      }
      try {
        for (const chunk of chunks) {
          const res = await apiFetch<BatchDeleteAudioResponse>(
            `/projects/${activeProjectId}/audio:batch-delete`,
            {
              method: "POST",
              body: JSON.stringify({ audio_ids: chunk }),
            },
          );
          deletedCount += res.deleted_count;
          deletedIds.push(...(res.deleted_ids ?? []));
          if (chunks.length > 1) {
            setBatchOpProgress((prev) =>
              prev ? { ...prev, done: Math.min(prev.total, prev.done + chunk.length) } : prev,
            );
          }
        }
      } finally {
        setBatchOpProgress(null);
      }
      return { deleted_count: deletedCount, deleted_ids: deletedIds };
    },
    onSuccess: async (res) => {
      const deletedSet = new Set(res.deleted_ids ?? []);
      deletedSet.forEach((id) => selectedFilesCacheRef.current.delete(id));
      setSelectedAudioKeys((prev) => prev.filter((k) => !deletedSet.has(String(k))));
      if (detailAudioId && deletedSet.has(detailAudioId)) setDetailAudioId(null);
      await invalidateAssignmentQueries();
      await queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] });
      notify("success", `Đã xóa ${res.deleted_count} file đã chọn.`);
    },
    onError: (err: Error) => notify("error", `Lỗi xóa hàng loạt: ${err.message}`),
  });

  const retryFailedMutation = useMutation({
    mutationFn: (audioIds?: string[]) =>
      apiFetch<RetryFailedPipelineResponse>(
        `/projects/${activeProjectId}/pipeline:retry-failed`,
        {
          method: "POST",
          body: JSON.stringify({ audio_ids: audioIds ?? null }),
        },
      ),
    onSuccess: async (res) => {
      await invalidateAssignmentQueries();
      const skipMsg =
        res.skipped_count > 0
          ? ` (bỏ qua ${res.skipped_count} file đã có người sửa để bảo vệ nhãn)`
          : "";
      if (res.retried_count > 0) {
        notify("success", `Đã xếp hàng chạy lại ${res.retried_count} file lỗi${skipMsg}.`);
      } else {
        notify("info", `Không có file lỗi nào được xếp hàng lại${skipMsg}.`);
      }
    },
    onError: (err: Error) => notify("error", `Không thể chạy lại file lỗi: ${err.message}`),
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
                  (<span className="mono">{fileKpis.totalFiles}</span> file)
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
            audioPageQuery.refetch();
            membersQuery.refetch();
            if (activeTab === "pool") poolQuery.refetch();
          }}
          loading={audioPageQuery.isFetching || poolQuery.isFetching}
        >
          Làm mới
        </Button>
      </div>

      {audioPageQuery.isError && (
        <Alert
          type="error"
          showIcon
          message="Chưa kết nối được API"
          description={(audioPageQuery.error as Error).message}
        />
      )}

      {/* Collapsible Unified Upload Card (Files & Folders) */}
      <Card
        size="small"
        style={{ borderColor: "var(--color-border)" }}
        styles={{ body: { padding: ingestCollapsed ? "0 16px" : "12px 16px" } }}
        title="Thêm file"
        extra={
          <Space size={8} wrap>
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
              icon={<BookOutlined />}
              onClick={() => setInstructionOpen(true)}
            >
              Hướng dẫn Server / MinIO
            </Button>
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
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              style={{ display: "none" }}
              onChange={async (e) => {
                const picked = e.target.files ? extractFilesFromInput(e.target.files) : [];
                e.target.value = "";
                await uploadMediaBatch(picked);
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={async (e) => {
                const picked = e.target.files ? extractFilesFromInput(e.target.files) : [];
                e.target.value = "";
                await uploadMediaBatch(picked);
              }}
            />

            <div
              className={isDragOver ? "upload-dropzone upload-dropzone--active" : "upload-dropzone"}
              onDragOver={(e) => {
                e.preventDefault();
                if (!isDragOver) setIsDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDragOver(false);
              }}
              onDrop={async (e) => {
                e.preventDefault();
                setIsDragOver(false);
                if (audioPageQuery.isError || Boolean(uploadQueue?.active) || scanningCount !== null) return;
                setScanningCount(0);
                try {
                  const dropped = await extractFilesFromDrop(e.dataTransfer, {
                    onProgress: (n) => setScanningCount(n),
                  });
                  setScanningCount(null);
                  await uploadMediaBatch(dropped);
                } finally {
                  setScanningCount(null);
                }
              }}
            >
              <InboxOutlined
                aria-hidden="true"
                style={{ fontSize: 28, color: "var(--color-primary)" }}
              />
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                Kéo thả file lẻ hoặc cả thư mục Audio / Video vào đây
              </div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                Hỗ trợ WAV, MP3, M4A, FLAC, OGG, OPUS, MP4, MOV, MKV, WEBM... · tự giữ tên thư mục gốc (1 cấp)
              </Typography.Text>
              <Space wrap size={8} style={{ marginTop: 4 }}>
                <Button
                  type="primary"
                  icon={<UploadOutlined />}
                  disabled={audioPageQuery.isError || Boolean(uploadQueue?.active) || scanningCount !== null}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Chọn file
                </Button>
                <Button
                  icon={<FolderOpenOutlined />}
                  disabled={audioPageQuery.isError || Boolean(uploadQueue?.active) || scanningCount !== null}
                  onClick={() => folderInputRef.current?.click()}
                >
                  Chọn thư mục
                </Button>
              </Space>
            </div>

            {scanningCount !== null && (
              <Alert
                type="info"
                showIcon
                icon={<LoadingOutlined />}
                style={{ padding: "6px 12px", fontSize: 12.5 }}
                message={
                  <span>
                    Đang quét thư mục… đã tìm thấy <strong className="mono">{scanningCount}</strong> file
                  </span>
                }
              />
            )}

            {uploadQueue && (() => {
              const retryableCount = uploadQueue.errors.filter((e) => !e.isDuplicate && e.retryItem).length;
              const shownErrors = uploadQueue.errors.slice(0, 50);
              const overflowErrors = Math.max(0, uploadQueue.errors.length - shownErrors.length);
              return (
                <div
                  style={{
                    padding: "10px 12px",
                    background: uploadQueue.failed > 0 && !uploadQueue.active ? "#FEF2F2" : "#F0F9FF",
                    border: `1px solid ${uploadQueue.failed > 0 && !uploadQueue.active ? "#FECACA" : "#BAE6FD"}`,
                    borderRadius: "var(--radius-sm)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      marginBottom: 6,
                      fontSize: 12.5,
                    }}
                  >
                    <Space size={8} wrap>
                      {uploadQueue.active ? (
                        <>
                          {uploadQueue.paused ? (
                            <PauseCircleOutlined style={{ color: "#D97706" }} />
                          ) : (
                            <LoadingOutlined style={{ color: "var(--color-primary)" }} />
                          )}
                          <span>
                            {uploadQueue.paused ? "Đang tạm dừng" : "Đang tải"}{" "}
                            <strong className="mono">{uploadQueue.done}/{uploadQueue.total}</strong>
                            {uploadQueue.currentName ? (
                              <>
                                : <span className="mono">{uploadQueue.currentName}</span>
                              </>
                            ) : null}
                          </span>
                        </>
                      ) : (
                        <span>
                          {uploadQueue.cancelled ? "Đã hủy hàng đợi:" : "Hoàn tất tải:"}{" "}
                          <strong className="mono">{uploadQueue.succeeded}/{uploadQueue.total}</strong> thành công
                          {uploadQueue.duplicates > 0 && (
                            <span style={{ color: "#64748B" }}> · {uploadQueue.duplicates} trùng</span>
                          )}
                          {uploadQueue.failed > 0 && (
                            <span style={{ color: "var(--color-destructive)" }}> · {uploadQueue.failed} lỗi</span>
                          )}
                          {uploadQueue.skippedUnsupported > 0 && (
                            <span style={{ color: "#64748B" }}> · bỏ qua {uploadQueue.skippedUnsupported} không hỗ trợ</span>
                          )}
                        </span>
                      )}
                    </Space>

                    <Space size={6} wrap>
                      {uploadQueue.active ? (
                        <>
                          <Button
                            size="small"
                            icon={uploadQueue.paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                            onClick={handleTogglePauseUpload}
                          >
                            {uploadQueue.paused ? "Tiếp tục" : "Tạm dừng"}
                          </Button>
                          <Button
                            size="small"
                            danger
                            icon={<StopOutlined />}
                            onClick={handleCancelUpload}
                          >
                            Hủy
                          </Button>
                        </>
                      ) : (
                        <>
                          {retryableCount > 0 && (
                            <Button
                              size="small"
                              type="primary"
                              icon={<ReloadOutlined />}
                              onClick={() => void handleRetryFailedUploads()}
                            >
                              Thử lại {retryableCount} file lỗi
                            </Button>
                          )}
                          {uploadQueue.errors.length > 0 && (
                            <Button
                              size="small"
                              onClick={() =>
                                setUploadQueue((prev) =>
                                  prev ? { ...prev, showErrors: !prev.showErrors } : prev,
                                )
                              }
                            >
                              {uploadQueue.showErrors
                                ? "Ẩn chi tiết"
                                : `Xem chi tiết (${uploadQueue.errors.length})`}
                            </Button>
                          )}
                          <Button
                            size="small"
                            type="text"
                            onClick={() => setUploadQueue(null)}
                          >
                            Đóng
                          </Button>
                        </>
                      )}
                    </Space>
                  </div>

                  {uploadQueue.active && (
                    <Progress
                      size="small"
                      percent={Math.round((uploadQueue.done / Math.max(1, uploadQueue.total)) * 100)}
                      status={uploadQueue.paused ? "normal" : "active"}
                      strokeColor="var(--color-primary)"
                      style={{ marginBottom: uploadQueue.total >= 200 ? 6 : 0 }}
                    />
                  )}

                  {uploadQueue.active && uploadQueue.total >= 200 && (
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginTop: 4, padding: "4px 10px", fontSize: 12 }}
                      message={
                        <span>
                          Đợt tải lớn (<strong className="mono">{uploadQueue.total}</strong> file): hàng đợi tự điều chỉnh luồng ({uploadQueue.activeConcurrency}/{MAX_UPLOAD_CONCURRENCY}) và xả RAM theo từng file. Với dữ liệu rất nặng, bạn cũng có thể dùng{" "}
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 2, height: "auto", fontSize: 12 }}
                            onClick={() => setInstructionOpen(true)}
                          >
                            Hướng dẫn Server / MinIO
                          </Button>
                          .
                        </span>
                      }
                    />
                  )}

                  {uploadQueue.showErrors && uploadQueue.errors.length > 0 && (
                    <div
                      style={{
                        marginTop: 8,
                        maxHeight: 180,
                        overflowY: "auto",
                        background: "#FFFFFF",
                        border: "1px solid var(--color-border)",
                        borderRadius: "var(--radius-sm)",
                        padding: "6px 10px",
                        fontSize: 12,
                      }}
                    >
                      {shownErrors.map((err, idx) => (
                        <div
                          key={`${err.name}-${idx}`}
                          style={{
                            padding: "3px 0",
                            borderBottom:
                              idx < shownErrors.length - 1 ? "1px solid #F1F5F9" : "none",
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <span className="mono" style={{ fontWeight: 500, flexShrink: 0, maxWidth: "45%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {err.name}
                          </span>
                          <span style={{ color: err.isDuplicate ? "#64748B" : "var(--color-destructive)", textAlign: "right" }}>
                            {err.isDuplicate ? "Trùng lặp: " : ""}
                            {err.reason}
                          </span>
                        </div>
                      ))}
                      {overflowErrors > 0 && (
                        <div style={{ paddingTop: 4, color: "var(--color-text-muted)" }}>
                          … và {overflowErrors} mục khác.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </Space>
        )}
      </Card>

      {/* Main Segment-First Workspace Card */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          {/* Shared Annotator Selection & Assignment Bar */}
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
                    Giao cho Annotator:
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
                        { label: "San đều phần còn lại", value: "rebalance" },
                        { label: "Gán lại mới", value: "replace" },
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
                              : "Giao việc"}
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
                            Gỡ giao việc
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
                            Gỡ việc ({selectedPoolIds.length})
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

          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as typeof activeTab)}
            items={[
              {
                key: "by-file",
                label: `Theo file (${fileKpis.totalFiles} file · ${fileKpis.totalSegments}đ)`,
                children: (() => {
                  const fileColumns = [
                    {
                      title: "STT",
                      key: "stt",
                      width: 60,
                      render: (_: unknown, _row: AudioFileDetail, idx: number) => (
                        <span
                          className="mono"
                          style={{ fontSize: 12, color: "var(--color-text-muted)", fontWeight: 600 }}
                        >
                          {(filePage - 1) * filePageSize + idx + 1}
                        </span>
                      ),
                    },
                    {
                      title: "File",
                      key: "file",
                      width: 230,
                      render: (_: unknown, row: AudioFileDetail) => (
                        <div style={{ minWidth: 170 }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 4,
                            }}
                          >
                            <span
                              className="mono"
                              style={{
                                fontWeight: 600,
                                fontSize: 13,
                                wordBreak: "break-word",
                              }}
                            >
                              {row.name}
                            </span>
                            {folderFilter === "all" && row.folder_name && (
                              <Tag
                                icon={<FolderOutlined />}
                                style={{ marginInlineEnd: 0, fontSize: 11, cursor: "pointer" }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFolderFilter(row.folder_name as string);
                                }}
                              >
                                {row.folder_name}
                              </Tag>
                            )}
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
                      width: 220,
                      render: (_: unknown, row: AudioFileDetail) => (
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
                      key: "allocation",
                      width: 245,
                      render: (_: unknown, row: AudioFileDetail) => (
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
                      width: 155,
                      align: "right" as const,
                      fixed: "right" as const,
                      render: (_: unknown, row: AudioFileDetail) => (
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
                              Gán nhãn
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
                  ];

                  const selectedKeySet = new Set(selectedAudioKeys.map(String));
                  const allVisibleSelected =
                    pageTotal > 0 &&
                    selectedAudioKeys.length >= pageTotal &&
                    pageItems.every((r) => selectedKeySet.has(r.id));
                  const someSelected = selectedAudioKeys.length > 0 && !allVisibleSelected;
                  const activeFolderIsNamed =
                    folderFilter !== "all" && folderFilter !== "__ungrouped__";

                  return (
                    <Space direction="vertical" size={12} style={{ width: "100%" }}>
                      {/* Folder filter & management bar (scales cleanly for any folder count) */}
                      {namedFolders.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                            padding: "6px 10px",
                            background: "#F8FAFC",
                            border: "1px solid var(--color-border)",
                            borderRadius: "var(--radius-sm)",
                          }}
                        >
                          <Space wrap size={6}>
                            <FolderOutlined style={{ color: "var(--color-primary)" }} />
                            {namedFolders.length <= MAX_INLINE_FOLDER_PILLS ? (
                              <>
                                <Button
                                  size="small"
                                  type={folderFilter === "all" ? "primary" : "default"}
                                  onClick={() => setFolderFilter("all")}
                                >
                                  Tất cả ({fileKpis.totalFiles})
                                </Button>
                                {namedFolders.map((f) => {
                                  const fname = f.name as string;
                                  return (
                                    <Button
                                      key={fname}
                                      size="small"
                                      type={folderFilter === fname ? "primary" : "default"}
                                      onClick={() => setFolderFilter(fname)}
                                    >
                                      {fname} ({f.file_count} · {f.segment_count}đ)
                                    </Button>
                                  );
                                })}
                                {ungroupedSummary && (
                                  <Button
                                    size="small"
                                    type={folderFilter === "__ungrouped__" ? "primary" : "default"}
                                    onClick={() => setFolderFilter("__ungrouped__")}
                                  >
                                    Chưa phân nhóm ({ungroupedSummary.file_count})
                                  </Button>
                                )}
                              </>
                            ) : (
                              <Select
                                showSearch
                                size="small"
                                aria-label="Lọc theo thư mục"
                                value={folderFilter}
                                onChange={setFolderFilter}
                                style={{ minWidth: 260 }}
                                optionFilterProp="label"
                                options={[
                                  {
                                    value: "all",
                                    label: `Tất cả thư mục (${fileKpis.totalFiles} file)`,
                                  },
                                  ...namedFolders.map((f) => ({
                                    value: f.name as string,
                                    label: `${f.name} (${f.file_count} file · ${f.segment_count}đ)`,
                                  })),
                                  ...(ungroupedSummary
                                    ? [
                                        {
                                          value: "__ungrouped__",
                                          label: `Chưa phân nhóm (${ungroupedSummary.file_count} file)`,
                                        },
                                      ]
                                    : []),
                                ]}
                              />
                            )}
                          </Space>

                          {activeFolderIsNamed && (
                            <Space size={4}>
                              <Button
                                size="small"
                                icon={<EditOutlined />}
                                onClick={() => {
                                  setRenameTargetFolder(folderFilter);
                                  setRenameFolderName(folderFilter);
                                }}
                              >
                                Đổi tên
                              </Button>
                              <Popconfirm
                                title={`Gỡ nhóm "${folderFilter}"?`}
                                description="Các file bên trong được chuyển ra ngoài, không bị xóa."
                                okText="Gỡ nhóm"
                                cancelText="Hủy"
                                onConfirm={() =>
                                  renameFolderMutation.mutate({
                                    old_name: folderFilter,
                                    new_name: null,
                                  })
                                }
                              >
                                <Button size="small">Gỡ nhóm</Button>
                              </Popconfirm>
                            </Space>
                          )}
                        </div>
                      )}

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
                              { label: `Tất cả (${fileKpis.totalFiles})`, value: "all" },
                              { label: `Đang chạy (${fileKpis.pendingFiles})`, value: "pending" },
                              { label: `Chưa giao (${fileKpis.unassignedFiles})`, value: "unassigned" },
                              { label: `Đã giao (${fileKpis.assignedFiles})`, value: "assigned" },
                              { label: `Lỗi (${fileKpis.failedFiles})`, value: "failed" },
                            ]}
                          />
                          <Input
                            allowClear
                            prefix={<SearchOutlined aria-hidden="true" />}
                            placeholder="Tìm tên file / thư mục..."
                            aria-label="Tìm tên file hoặc thư mục"
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                            style={{ width: 210 }}
                          />
                        </Space>

                        <Space wrap size={6}>
                          {fileKpis.failedFiles > 0 && (
                            <Button
                              size="small"
                              danger
                              icon={<ReloadOutlined />}
                              loading={retryFailedMutation.isPending}
                              onClick={() => retryFailedMutation.mutate(undefined)}
                            >
                              Chạy lại lỗi ({fileKpis.failedFiles})
                            </Button>
                          )}
                          <Button
                            size="small"
                            icon={<FolderAddOutlined />}
                            disabled={fileKpis.totalFiles === 0}
                            onClick={openGroupFolderModal}
                          >
                            Gộp thư mục
                          </Button>
                          <Button
                            size="small"
                            loading={selectingAllIds}
                            disabled={pageTotal === 0}
                            onClick={() => void handleSelectAllMatchingFiles()}
                          >
                            {allVisibleSelected
                              ? `Bỏ chọn (${selectedAudioKeys.length})`
                              : `Chọn tất cả (${pageTotal})`}
                          </Button>
                          {selectedAudioKeys.length > 0 && !allVisibleSelected && (
                            <Button
                              size="small"
                              type="link"
                              style={{ paddingInline: 4 }}
                              onClick={() => setSelectedAudioKeys([])}
                            >
                              Bỏ chọn ({selectedAudioKeys.length})
                            </Button>
                          )}
                        </Space>
                      </div>

                      {batchOpProgress && (
                        <div
                          style={{
                            padding: "8px 12px",
                            background: "#F0F9FF",
                            border: "1px solid #BAE6FD",
                            borderRadius: "var(--radius-sm)",
                          }}
                        >
                          <div style={{ fontSize: 12, marginBottom: 4 }}>
                            <LoadingOutlined style={{ marginRight: 6 }} />
                            {batchOpProgress.label}:{" "}
                            <strong className="mono">
                              {batchOpProgress.done}/{batchOpProgress.total}
                            </strong>{" "}
                            file (lô {BATCH_MUTATION_CHUNK_SIZE})
                          </div>
                          <Progress
                            size="small"
                            percent={Math.round(
                              (batchOpProgress.done / Math.max(1, batchOpProgress.total)) * 100,
                            )}
                            style={{ marginBottom: 0 }}
                          />
                        </div>
                      )}

                      {selectedAudioKeys.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                            padding: "6px 12px",
                            background: "#F8FAFC",
                            border: "1px solid var(--color-border)",
                            borderRadius: "var(--radius-sm)",
                          }}
                        >
                          <Typography.Text style={{ fontSize: 12.5 }}>
                            Đang chọn <strong className="mono">{selectedAudioKeys.length}</strong> file
                          </Typography.Text>
                          <Space wrap size={6}>
                            <Button
                              size="small"
                              icon={<FolderAddOutlined />}
                              onClick={openGroupFolderModal}
                            >
                              Gộp vào thư mục ({selectedAudioKeys.length})
                            </Button>
                            <Popconfirm
                              title={`Xóa ${selectedAudioKeys.length} file đã chọn?`}
                              description="File gốc Drop-zone / MinIO được giữ nguyên."
                              okText="Xóa"
                              cancelText="Hủy"
                              okButtonProps={{
                                danger: true,
                                loading: batchDeleteMutation.isPending,
                              }}
                              onConfirm={() =>
                                batchDeleteMutation.mutate(
                                  selectedAudioKeys.map((k) => String(k)),
                                )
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
                          </Space>
                        </div>
                      )}

                      <Table<AudioFileDetail>
                        size="middle"
                        loading={audioPageQuery.isLoading || audioPageQuery.isFetching}
                        rowKey="id"
                        dataSource={pageItems}
                        scroll={{ x: 880 }}
                        pagination={{
                          current: filePage,
                          pageSize: filePageSize,
                          total: pageTotal,
                          showSizeChanger: true,
                          pageSizeOptions: [15, 30, 50],
                          onChange: (nextPage, nextSize) => {
                            if (nextSize !== filePageSize) {
                              setFilePageSize(nextSize);
                              setFilePage(1);
                            } else {
                              setFilePage(nextPage);
                            }
                          },
                          showTotal: (t, range) => `${range[0]}–${range[1]} / ${t} file`,
                        }}
                        rowSelection={{
                          type: "checkbox",
                          preserveSelectedRowKeys: true,
                          selectedRowKeys: selectedAudioKeys,
                          columnTitle: (
                            <Tooltip title={`Chọn tất cả ${pageTotal} file (mọi trang)`}>
                              <Checkbox
                                checked={allVisibleSelected}
                                indeterminate={someSelected}
                                disabled={selectingAllIds || pageTotal === 0}
                                aria-label="Chọn tất cả file trên mọi trang"
                                onChange={(e) =>
                                  void handleSelectAllMatchingFiles(e.target.checked)
                                }
                              />
                            </Tooltip>
                          ),
                          onSelect: (record, selected) => {
                            selectedFilesCacheRef.current.set(record.id, record);
                            setSelectedAudioKeys((prev) => {
                              if (selected) {
                                const set = new Set(prev.map(String));
                                set.add(record.id);
                                return Array.from(set);
                              }
                              return prev.filter((k) => String(k) !== record.id);
                            });
                          },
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
                        locale={{
                          emptyText:
                            "Chưa có file nào khớp bộ lọc. Kéo thả file hoặc thư mục ở khung Thêm file.",
                        }}
                        columns={fileColumns}
                      />
                    </Space>
                  );
                })(),
              },
              {
                key: "pool",
                label: `Tất cả đoạn (${poolQuery.data?.total ?? fileKpis.totalSegments})`,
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
                            ...pageItems.map((f) => ({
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
                                ellipsis={{ tooltip: val.toLocaleLowerCase("vi") }}
                                style={{ maxWidth: 320, fontSize: 12.5 }}
                              >
                                {val.toLocaleLowerCase("vi")}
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
            ]}
          />
        </Space>
      </Card>

      {/* Modal: Server / MinIO CLI Instructions */}
      <Modal
        title="Hướng dẫn đẩy dữ liệu từ Server / MinIO"
        open={instructionOpen}
        width={680}
        onCancel={() => setInstructionOpen(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setInstructionOpen(false)}>
            Đóng
          </Button>,
        ]}
      >
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <Typography.Text type="secondary">
            Với dữ liệu dung lượng lớn (hàng chục GB), bạn đẩy thẳng lên Server hoặc MinIO rồi
            chạy CLI sync để không chiếm RAM trình duyệt. File đặt trong{" "}
            <code className="mono">&lt;TenThuMuc&gt;/</code> sẽ tự động được nhóm thành thư mục
            1 cấp trong tab <strong>Theo file</strong>.
          </Typography.Text>

          <div>
            <Typography.Text strong>1. Thư mục Server (Drop-zone)</Typography.Text>
            <Typography.Paragraph
              copyable
              code
              style={{ display: "block", marginTop: 4, whiteSpace: "pre-wrap" }}
            >
              {`rsync -avh ./ThuMucAudio/ /srv/voicelabel/incoming/${activeProjectId}/ThuMucAudio/`}
            </Typography.Paragraph>
            <Typography.Paragraph
              copyable
              code
              style={{ display: "block", whiteSpace: "pre-wrap" }}
            >
              {`uv run python -m voice_api.cli.sync_ingest dropzone --project ${activeProjectId}`}
            </Typography.Paragraph>
          </div>

          <Divider style={{ margin: "4px 0" }} />

          <div>
            <Typography.Text strong>2. MinIO Bucket (incoming/)</Typography.Text>
            <Typography.Paragraph
              copyable
              code
              style={{ display: "block", marginTop: 4, whiteSpace: "pre-wrap" }}
            >
              {`mc mirror ./ThuMucAudio/ local/incoming/${activeProjectId}/ThuMucAudio/`}
            </Typography.Paragraph>
            <Typography.Paragraph
              copyable
              code
              style={{ display: "block", whiteSpace: "pre-wrap" }}
            >
              {`uv run python -m voice_api.cli.sync_ingest minio --project ${activeProjectId}`}
            </Typography.Paragraph>
          </div>

          <Alert
            type="info"
            showIcon
            message="Nếu đã bật Webhook MinIO (s3:ObjectCreated), hệ thống tự động xếp hàng xử lý ngay khi mc mirror hoàn tất — không cần chạy lệnh sync thủ công."
          />
        </Space>
      </Modal>

      {/* Modal: Group files into a folder (picker + STT range) */}
      <Modal
        title="Gộp thư mục"
        open={groupModalOpen}
        width={620}
        onCancel={() => {
          setGroupModalOpen(false);
          setGroupTargetName("");
          setModalSelectedIds([]);
          setModalIndexInput("");
          setModalSearch("");
        }}
        onOk={() => {
          if (modalSelectedIds.length === 0) {
            notify("warning", "Hãy chọn ít nhất 1 file hoặc nhập khoảng STT.");
            return;
          }
          const cleaned = groupTargetName.trim();
          setFolderMutation.mutate({
            audio_ids: modalSelectedIds,
            folder_name: cleaned || null,
          });
        }}
        okText={`Gộp ${modalSelectedIds.length} file`}
        okButtonProps={{ disabled: modalSelectedIds.length === 0 }}
        cancelText="Hủy"
        confirmLoading={setFolderMutation.isPending}
      >
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <div>
            <Typography.Text strong style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}>
              Tên thư mục
            </Typography.Text>
            <AutoComplete
              style={{ width: "100%" }}
              placeholder="Chọn thư mục có sẵn hoặc nhập tên mới (để trống để gỡ khỏi thư mục)"
              value={groupTargetName}
              onChange={setGroupTargetName}
              options={existingFolderNames.map((name) => ({ value: name, label: name }))}
              filterOption={(input, option) =>
                (option?.value ?? "").toLowerCase().includes(input.toLowerCase())
              }
            />
          </div>

          <div>
            <Typography.Text strong style={{ fontSize: 12.5, display: "block", marginBottom: 4 }}>
              Chọn nhanh theo khoảng STT (1–{modalPageQuery.data?.total ?? fileKpis.totalFiles})
            </Typography.Text>
            <Space.Compact style={{ width: "100%" }}>
              <Input
                aria-label="Nhập khoảng STT muốn gộp"
                placeholder="Ví dụ: 1-50, 80, 120-300"
                value={modalIndexInput}
                onChange={(e) => setModalIndexInput(e.target.value)}
                onPressEnter={() => void applyModalIndexSelection()}
              />
              <Button loading={modalBusy} onClick={() => void applyModalIndexSelection()}>
                Chọn theo STT
              </Button>
            </Space.Compact>
          </div>

          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
                marginBottom: 6,
              }}
            >
              <Space size={6} wrap>
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined aria-hidden="true" />}
                  placeholder="Tìm tên file..."
                  value={modalSearch}
                  onChange={(e) => {
                    setModalSearch(e.target.value);
                    setModalPage(1);
                  }}
                  style={{ width: 200 }}
                />
                <Button
                  size="small"
                  type="link"
                  loading={modalBusy}
                  style={{ paddingInline: 4 }}
                  onClick={() => void handleModalSelectAll()}
                >
                  Chọn tất cả ({modalPageQuery.data?.total ?? fileKpis.totalFiles})
                </Button>
                {modalSelectedIds.length > 0 && (
                  <Button
                    size="small"
                    type="link"
                    style={{ paddingInline: 4 }}
                    onClick={() => setModalSelectedIds([])}
                  >
                    Bỏ chọn
                  </Button>
                )}
              </Space>
              <Tag color={modalSelectedIds.length > 0 ? "cyan" : "default"} style={{ marginInlineEnd: 0 }}>
                Đã chọn <span className="mono">{modalSelectedIds.length}</span>/
                <span className="mono">{modalPageQuery.data?.total ?? fileKpis.totalFiles}</span> file
              </Tag>
            </div>

            {(() => {
              const list = modalPageQuery.data?.items ?? [];
              const totalMatching = modalPageQuery.data?.total ?? 0;
              const modalSet = new Set(modalSelectedIds);

              return (
                <>
                  <div
                    style={{
                      maxHeight: 280,
                      overflowY: "auto",
                      border: "1px solid var(--color-border)",
                      borderRadius: "var(--radius-sm)",
                      background: "#FFFFFF",
                    }}
                  >
                    {modalPageQuery.isLoading ? (
                      <div style={{ padding: 16, textAlign: "center", color: "var(--color-text-muted)", fontSize: 12.5 }}>
                        <LoadingOutlined style={{ marginRight: 6 }} />
                        Đang tải danh sách file…
                      </div>
                    ) : list.length === 0 ? (
                      <div style={{ padding: 16, textAlign: "center", color: "var(--color-text-muted)", fontSize: 12.5 }}>
                        Không có file nào khớp tìm kiếm.
                      </div>
                    ) : (
                      list.map((f, idx) => {
                        const checked = modalSet.has(f.id);
                        const stt = (modalPage - 1) * MODAL_PAGE_SIZE + idx + 1;
                        return (
                          <div
                            key={f.id}
                            onClick={() => {
                              setModalSelectedIds((prev) =>
                                prev.includes(f.id)
                                  ? prev.filter((id) => id !== f.id)
                                  : [...prev, f.id],
                              );
                            }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              padding: "7px 10px",
                              borderBottom: "1px solid var(--color-border)",
                              cursor: "pointer",
                              background: checked ? "#F0F9FF" : "transparent",
                            }}
                          >
                            <Space size={8} style={{ minWidth: 0 }}>
                              <Checkbox checked={checked} />
                              <span
                                className="mono"
                                style={{
                                  fontSize: 12,
                                  color: "var(--color-text-muted)",
                                  minWidth: 32,
                                }}
                              >
                                #{stt}
                              </span>
                              <span
                                className="mono"
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 500,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  maxWidth: 320,
                                }}
                              >
                                {f.name}
                              </span>
                            </Space>
                            <Space size={4}>
                              {f.folder_name && (
                                <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  {f.folder_name}
                                </Tag>
                              )}
                              <span
                                className="mono"
                                style={{ fontSize: 11.5, color: "var(--color-text-muted)", whiteSpace: "nowrap" }}
                              >
                                {f.segment_count ?? 0}đ
                              </span>
                            </Space>
                          </div>
                        );
                      })
                    )}
                  </div>
                  {totalMatching > MODAL_PAGE_SIZE && (
                    <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                      <Pagination
                        size="small"
                        current={modalPage}
                        pageSize={MODAL_PAGE_SIZE}
                        total={totalMatching}
                        showSizeChanger={false}
                        showTotal={(t, range) => `${range[0]}–${range[1]} / ${t} file`}
                        onChange={(p) => setModalPage(p)}
                      />
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </Space>
      </Modal>

      {/* Modal: Rename folder */}
      <Modal
        title={renameTargetFolder ? `Đổi tên thư mục "${renameTargetFolder}"` : "Đổi tên thư mục"}
        open={Boolean(renameTargetFolder)}
        onCancel={() => {
          setRenameTargetFolder(null);
          setRenameFolderName("");
        }}
        onOk={() => {
          if (!renameTargetFolder) return;
          const cleaned = renameFolderName.trim();
          if (!cleaned) {
            notify("error", "Tên thư mục không được để trống (hoặc dùng nút Gỡ nhóm).");
            return;
          }
          renameFolderMutation.mutate({
            old_name: renameTargetFolder,
            new_name: cleaned,
          });
        }}
        okText="Đổi tên"
        cancelText="Hủy"
        confirmLoading={renameFolderMutation.isPending}
      >
        <Input
          aria-label="Tên thư mục mới"
          placeholder="Nhập tên thư mục mới..."
          value={renameFolderName}
          onChange={(e) => setRenameFolderName(e.target.value)}
          onPressEnter={() => {
            if (!renameTargetFolder) return;
            const cleaned = renameFolderName.trim();
            if (cleaned) {
              renameFolderMutation.mutate({
                old_name: renameTargetFolder,
                new_name: cleaned,
              });
            }
          }}
          autoFocus
        />
      </Modal>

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
