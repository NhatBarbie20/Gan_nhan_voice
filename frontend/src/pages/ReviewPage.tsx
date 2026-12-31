import {
  CheckOutlined,
  CloseOutlined,
  LeftOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  StepBackwardOutlined,
  SwapOutlined,
  TeamOutlined,
  UnlockOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type Key } from "react";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { PageSkeleton } from "../components/PageSkeleton";
import {
  ReviewAllocationBar,
  ReviewFileSegmentsExpandPanel,
} from "../components/ReviewAllocationBar";
import { ReviewDiffPanel } from "../components/ReviewDiffPanel";
import { useAuth } from "../context/RolePreviewContext";
import { getAnnotatorColor, shortDisplayName } from "../utils/annotatorColors";
import { formatDateTimeVN } from "../utils/datetime";

type ReviewQueueResponse = components["schemas"]["ReviewQueueResponse"];
type ReviewQueueItem = components["schemas"]["ReviewQueueItem"];
type ReviewDecisionResponse = components["schemas"]["ReviewDecisionResponse"];
type ReviewOverviewResponse = components["schemas"]["ReviewOverviewResponse"];
type ReviewerAssignmentBrief = components["schemas"]["ReviewerAssignmentBrief"];
type ReassignReviewResponse = components["schemas"]["ReassignReviewResponse"];
type DispatchReviewResponse = components["schemas"]["DispatchReviewResponse"];
type ReviewFileDispatchRow = components["schemas"]["ReviewFileDispatchRow"];
type AnnotatorProgressRow = components["schemas"]["AnnotatorProgressRow"];
type AudioMediaResponse = components["schemas"]["AudioMediaResponse"];

type ReassignTarget = {
  audio_id: string;
  audio_name: string;
  editor_id: string;
  editor_name: string;
  reviewers: ReviewerAssignmentBrief[];
};

type QueueFilter = "all" | "pending" | "red" | "edited" | "reviewed";

const REJECT_REASON_CHIPS = [
  "Sai từ",
  "Thiếu / thừa từ",
  "Sai dấu thanh",
  "Sai tên riêng",
  "Chấm Đúng/Sai nhầm",
  "Thiếu tag / PII",
];

const ERROR_LABEL_MAP: Record<string, string> = {
  sai_tu: "Sai từ",
  thieu_tu: "Thiếu từ",
  thua_tu: "Thừa từ",
  sai_dau_thanh: "Sai dấu thanh",
  sai_phu_am: "Sai phụ âm l/n",
  sai_ten_rieng: "Sai tên riêng",
};

const PRIORITY_TEXT: Record<string, string> = {
  red: "Đỏ",
  yellow: "Vàng",
  green: "Xanh",
};

function formatClock(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

export default function ReviewPage() {
  const { activeProjectId, role, user, notify } = useAuth();
  const isAdmin = role === "super_admin" || role === "admin";
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<"queue" | "overview">("queue");
  const [selectedAudioId, setSelectedAudioId] = useState<string>("all");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [selectedSegId, setSelectedSegId] = useState<string | null>(null);

  const [rejectReason, setRejectReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [quickFixText, setQuickFixText] = useState("");

  // Admin overview states
  const [reassignBatch, setReassignBatch] = useState<ReassignTarget | null>(null);
  const [reassignReviewerIds, setReassignReviewerIds] = useState<string[]>([]);
  const [lockedAudioFilter, setLockedAudioFilter] = useState<string>("all");
  const [selectedReviewerIds, setSelectedReviewerIds] = useState<string[]>([]);
  const [selectedDispatchAudioKeys, setSelectedDispatchAudioKeys] = useState<Key[]>([]);
  const [expandedDispatchAudioKeys, setExpandedDispatchAudioKeys] = useState<Key[]>([]);
  const [dispatchScope, setDispatchScope] = useState<"in_review" | "all_labeled">("all_labeled");
  const [progressView, setProgressView] = useState<"reviewer" | "annotator">("reviewer");

  // Audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const segEndRef = useRef<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeS, setCurrentTimeS] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);

  const queueQuery = useQuery<ReviewQueueResponse>({
    queryKey: ["review-queue", activeProjectId],
    queryFn: () =>
      apiFetch<ReviewQueueResponse>(`/projects/${activeProjectId}/reviews/queue`),
    enabled: Boolean(activeProjectId),
    retry: 1,
  });

  const overviewQuery = useQuery<ReviewOverviewResponse>({
    queryKey: ["review-overview", activeProjectId],
    queryFn: () =>
      apiFetch<ReviewOverviewResponse>(`/projects/${activeProjectId}/reviews/overview`),
    enabled: Boolean(activeProjectId && isAdmin && activeTab === "overview"),
    retry: 1,
  });

  const pendingItems = queueQuery.data?.items ?? [];
  const reviewedItems = queueQuery.data?.reviewed_items ?? [];
  const allItems = useMemo(
    () => [...pendingItems, ...reviewedItems],
    [pendingItems, reviewedItems],
  );
  const fileSummaries = queueQuery.data?.files ?? [];

  const visibleItems = useMemo(() => {
    return allItems.filter((item) => {
      if (selectedAudioId !== "all" && item.audio_id !== selectedAudioId) return false;
      if (queueFilter === "pending") return item.status === "in_review";
      if (queueFilter === "reviewed") return item.status !== "in_review";
      if (queueFilter === "red") return item.priority === "red";
      if (queueFilter === "edited") {
        return item.verdict === "incorrect" || (item.wer_vs_final ?? 0) > 0;
      }
      return true;
    });
  }, [allItems, selectedAudioId, queueFilter]);

  const visiblePending = useMemo(
    () => visibleItems.filter((i) => i.status === "in_review"),
    [visibleItems],
  );
  const visibleReviewed = useMemo(
    () => visibleItems.filter((i) => i.status !== "in_review"),
    [visibleItems],
  );

  useEffect(() => {
    if (visibleItems.length === 0) {
      setSelectedSegId(null);
      return;
    }
    if (!selectedSegId || !visibleItems.some((i) => i.segment_id === selectedSegId)) {
      setSelectedSegId(
        visiblePending[0]?.segment_id ?? visibleItems[0].segment_id,
      );
    }
  }, [visibleItems, visiblePending, selectedSegId]);

  const currentIdx = useMemo(
    () =>
      selectedSegId
        ? Math.max(0, visibleItems.findIndex((i) => i.segment_id === selectedSegId))
        : 0,
    [visibleItems, selectedSegId],
  );
  const current: ReviewQueueItem | null = visibleItems[currentIdx] ?? null;
  const isReviewedItem = Boolean(current && current.status !== "in_review");
  const nextItem: ReviewQueueItem | null =
    visiblePending.find((i) => i.segment_id !== current?.segment_id) ?? null;

  // Reset form states when active segment changes
  useEffect(() => {
    setRejectReason("");
    setReasonError(null);
    setQuickFixText((current?.current_text ?? current?.asr_text ?? "").toLocaleLowerCase("vi"));
    segEndRef.current = current ? current.end_ms / 1000 : 0;
    if (audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
  }, [current?.segment_id]);

  // Fetch media & peaks for active segment's audio
  const activeAudioId = current?.audio_id ?? null;
  const mediaQuery = useQuery<AudioMediaResponse>({
    queryKey: ["audio-media", activeAudioId],
    queryFn: () => apiFetch<AudioMediaResponse>(`/audio/${activeAudioId}/media`),
    enabled: Boolean(activeAudioId),
    staleTime: 10 * 60 * 1000,
  });

  const peaksQuery = useQuery<{ peaks: number[]; duration_s?: number }>({
    queryKey: ["audio-peaks", activeAudioId, mediaQuery.data?.peaks_url],
    queryFn: async () => {
      const url = mediaQuery.data?.peaks_url;
      if (!url) return { peaks: [] };
      const res = await fetch(url);
      if (!res.ok) return { peaks: [] };
      return res.json();
    },
    enabled: Boolean(activeAudioId && mediaQuery.data?.peaks_url),
    staleTime: 10 * 60 * 1000,
  });

  const peaks = peaksQuery.data?.peaks ?? [];
  const totalDurationS =
    mediaQuery.data?.duration_s ?? peaksQuery.data?.duration_s ?? 0;

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const playSegment = useCallback((seg: ReviewQueueItem, fromStart = false) => {
    const el = audioRef.current;
    if (!el || !mediaQuery.data?.audio_url) return;
    const startS = seg.start_ms / 1000;
    const endS = seg.end_ms / 1000;
    segEndRef.current = endS;
    if (fromStart || el.currentTime < startS || el.currentTime >= endS - 0.05) {
      el.currentTime = startS;
    }
    el.playbackRate = playbackRate;
    el.play().catch(() => {
      notify("warning", "Không thể phát audio — bấm lại nút Phát.");
    });
  }, [mediaQuery.data?.audio_url, playbackRate, notify]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !current) return;
    if (!el.paused) {
      el.pause();
    } else {
      playSegment(current, false);
    }
  }, [current, playSegment]);

  const seekRelative = useCallback((deltaS: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || 99999, el.currentTime + deltaS));
  }, []);

  // Preload next pending segment's media & peaks in the background for instant transitions
  useEffect(() => {
    const nextAid = nextItem?.audio_id;
    if (!nextAid || nextAid === activeAudioId) return;
    void (async () => {
      try {
        const media = await queryClient.fetchQuery<AudioMediaResponse>({
          queryKey: ["audio-media", nextAid],
          queryFn: () => apiFetch<AudioMediaResponse>(`/audio/${nextAid}/media`),
          staleTime: 10 * 60 * 1000,
        });
        if (media?.peaks_url) {
          void queryClient.prefetchQuery({
            queryKey: ["audio-peaks", nextAid, media.peaks_url],
            queryFn: async () => {
              const res = await fetch(media.peaks_url);
              if (!res.ok) return { peaks: [] };
              return res.json();
            },
            staleTime: 10 * 60 * 1000,
          });
        }
      } catch {
        // Silent prefetch failure; active query will retry on navigation.
      }
    })();
  }, [nextItem?.audio_id, activeAudioId, queryClient]);

  const invalidateReviewData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["review-queue", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["review-overview", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["review-audio-segments", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio-page", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["project-audio", activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ["audio-segments"] }),
      queryClient.invalidateQueries({ queryKey: ["my-queue"] }),
      queryClient.invalidateQueries({ queryKey: ["project-stats", activeProjectId] }),
    ]);
  };

  const invalidateAfterDecisionBackground = (escalated: boolean) => {
    if (escalated) {
      void queryClient.invalidateQueries({ queryKey: ["review-queue", activeProjectId] });
    }
    void queryClient.invalidateQueries({
      queryKey: ["review-overview", activeProjectId],
      refetchType: "active",
    });
    void queryClient.invalidateQueries({
      queryKey: ["review-audio-segments", activeProjectId],
      refetchType: "none",
    });
    void queryClient.invalidateQueries({
      queryKey: ["project-audio-page", activeProjectId],
      refetchType: "none",
    });
    void queryClient.invalidateQueries({
      queryKey: ["project-audio", activeProjectId],
      refetchType: "none",
    });
    void queryClient.invalidateQueries({
      queryKey: ["audio-segments"],
      refetchType: "none",
    });
    void queryClient.invalidateQueries({
      queryKey: ["my-queue"],
      refetchType: "none",
    });
    void queryClient.invalidateQueries({
      queryKey: ["project-stats", activeProjectId],
      refetchType: "none",
    });
  };

  const dispatchMutation = useMutation({
    mutationFn: (payload: {
      reviewer_ids: string[];
      segment_ids?: string[];
      audio_ids?: string[];
      scope?: "in_review" | "all_labeled";
      only_unassigned?: boolean;
    }) =>
      apiFetch<DispatchReviewResponse>(
        `/projects/${activeProjectId}/reviews:dispatch`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: async (res) => {
      await invalidateReviewData();
      if (res.unassigned_count > 0 && res.dispatched_count === 0) {
        notify("success", `Đã gỡ Reviewer khỏi ${res.unassigned_count} đoạn chờ duyệt.`);
      } else {
        const parts = [`Đã chia ${res.dispatched_count} đoạn`];
        if (res.promoted_count > 0) parts.push(`đưa thêm ${res.promoted_count} đoạn vào chờ duyệt`);
        if (res.skipped_self_review_count > 0) {
          parts.push(`bỏ qua ${res.skipped_self_review_count} đoạn tự sửa`);
        }
        notify("success", parts.join(" · ") + ".");
      }
      setSelectedDispatchAudioKeys([]);
    },
    onError: (err: Error) => notify("error", err.message),
  });

  const decisionMutation = useMutation({
    mutationFn: (payload: {
      segment_id: string;
      decision: "approve" | "reject";
      reason?: string | null;
      edited_text?: string | null;
      version: number;
    }) =>
      apiFetch<ReviewDecisionResponse>("/reviews", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: (res, vars) => {
      const nextPending = visiblePending.find(
        (i) => i.segment_id !== res.segment_id,
      );

      // Instantly patch review-queue cache so the UI moves to the next segment with zero wait.
      queryClient.setQueryData<ReviewQueueResponse>(
        ["review-queue", activeProjectId],
        (prev) => {
          if (!prev) return prev;
          const decidedItem = prev.items.find((i) => i.segment_id === res.segment_id);
          if (!decidedItem) return prev;

          const remainingItems = prev.items
            .filter((i) => i.segment_id !== res.segment_id)
            .map((it) =>
              it.audio_id === decidedItem.audio_id && it.editor_id === decidedItem.editor_id
                ? { ...it, batch_stats: res.batch_stats }
                : it,
            );

          const updatedReviewed: ReviewQueueItem = {
            ...decidedItem,
            status: res.segment_status,
            version: res.version,
            current_text: vars.edited_text ?? decidedItem.current_text,
            reviewer_id: user?.id ?? decidedItem.reviewer_id,
            reviewer_name: user?.full_name || user?.email || decidedItem.reviewer_name,
            latest_review: {
              id: res.review_id,
              decision: res.decision,
              reason: vars.reason ?? null,
              reviewer_id: user?.id ?? decidedItem.reviewer_id ?? "",
              reviewer_name: user?.full_name || user?.email || "Reviewer",
              created_at: new Date().toISOString(),
            },
            batch_stats: res.batch_stats,
          };

          const nextFiles = prev.files.map((f) => {
            if (f.audio_id !== decidedItem.audio_id) return f;
            const pendingCount = Math.max(0, f.pending_count - 1);
            const approvedCount = f.approved_count + (res.decision === "approve" ? 1 : 0);
            const rejectedCount = f.rejected_count + (res.decision === "reject" ? 1 : 0);
            return {
              ...f,
              pending_count: pendingCount,
              approved_count: approvedCount,
              rejected_count: rejectedCount,
            };
          });

          const nextReviewedItems = [
            updatedReviewed,
            ...(prev.reviewed_items ?? [])
              .filter((r) => r.segment_id !== res.segment_id)
              .map((it) =>
                it.audio_id === decidedItem.audio_id && it.editor_id === decidedItem.editor_id
                  ? { ...it, batch_stats: res.batch_stats }
                  : it,
              ),
          ];

          return {
            ...prev,
            total_pending: Math.max(0, prev.total_pending - 1),
            total_completed: prev.total_completed + (res.decision === "approve" ? 1 : 0),
            files: nextFiles,
            items: remainingItems,
            reviewed_items: nextReviewedItems,
          };
        },
      );

      setSelectedSegId(nextPending ? nextPending.segment_id : res.segment_id);
      setRejectReason("");
      setReasonError(null);
      invalidateAfterDecisionBackground(res.escalated_to_100pct);

      if (res.decision === "approve") {
        notify(
          "success",
          res.quick_fixed
            ? "Đã lưu sửa nhanh & Approve đoạn."
            : "Đã Approve đoạn.",
        );
      } else if (res.escalated_to_100pct && res.escalated_segments_count > 0) {
        notify(
          "warning",
          `Đã Reject — tỉ lệ Reject vượt ngưỡng ${res.batch_stats.reject_threshold_pct}%, tự động chuyển thêm ${res.escalated_segments_count} đoạn còn lại của ${res.batch_stats.editor_name} lên duyệt 100%.`,
        );
      } else {
        notify("info", "Đã Reject và trả đoạn về cho Annotator sửa lại.");
      }
    },
    onError: (err: Error) => notify("error", err.message),
  });

  const reassignMutation = useMutation({
    mutationFn: (payload: {
      audio_id: string;
      editor_id?: string | null;
      reviewer_ids: string[];
    }) =>
      apiFetch<ReassignReviewResponse>(
        `/projects/${activeProjectId}/reviews:reassign`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: async (res) => {
      await invalidateReviewData();
      notify("success", `Đã chuyển ${res.reassigned_count} đoạn chờ duyệt sang Reviewer mới.`);
      setReassignBatch(null);
      setReassignReviewerIds([]);
    },
    onError: (err: Error) => notify("error", err.message),
  });

  const reopenMutation = useMutation({
    mutationFn: (segmentId: string) =>
      apiFetch(`/segments/${segmentId}:reopen`, { method: "POST" }),
    onSuccess: async () => {
      await invalidateReviewData();
      notify("success", "Đã mở khóa đoạn về trạng thái Đang sửa.");
    },
    onError: (err: Error) => notify("error", err.message),
  });

  const annotatorBaseText = (
    current?.annotator_text ??
    current?.current_text ??
    current?.asr_text ??
    ""
  ).trim();
  const hasQuickFixChanges =
    Boolean(current) &&
    !isReviewedItem &&
    quickFixText.trim().toLocaleLowerCase("vi") !== annotatorBaseText.toLocaleLowerCase("vi");

  const handleApprove = useCallback(() => {
    if (!current || isReviewedItem || decisionMutation.isPending) return;
    const edited = quickFixText.trim();
    if (!edited) {
      notify("error", "Nội dung sửa nhanh không được để trống.");
      return;
    }
    decisionMutation.mutate({
      segment_id: current.segment_id,
      decision: "approve",
      edited_text: hasQuickFixChanges ? edited.toLocaleUpperCase("vi") : null,
      version: current.version,
    });
  }, [current, isReviewedItem, decisionMutation, quickFixText, hasQuickFixChanges, notify]);

  const handleReject = useCallback(() => {
    if (!current || isReviewedItem || decisionMutation.isPending) return;
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      setReasonError("Bắt buộc nhập hoặc chọn nhanh lý do khi Reject.");
      return;
    }
    setReasonError(null);
    decisionMutation.mutate({
      segment_id: current.segment_id,
      decision: "reject",
      reason: trimmed,
      version: current.version,
    });
  }, [current, decisionMutation, rejectReason]);

  // Keyboard shortcuts: Ctrl+Space (play), A (approve), R (reject)
  useEffect(() => {
    if (activeTab !== "queue") return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if (e.ctrlKey && e.code === "Space") {
        e.preventDefault();
        togglePlay();
        return;
      }
      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleApprove();
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        handleReject();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab, togglePlay, handleApprove, handleReject]);

  const appendReasonChip = (label: string) => {
    setReasonError(null);
    setRejectReason((prev) => {
      const parts = prev
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.includes(label)) {
        return parts.filter((s) => s !== label).join("; ");
      }
      return [...parts, label].join("; ");
    });
  };

  const completedTotal = queueQuery.data?.total_completed ?? 0;
  const pendingTotal = queueQuery.data?.total_pending ?? 0;
  const progressPct =
    completedTotal + pendingTotal > 0
      ? Math.round((completedTotal / (completedTotal + pendingTotal)) * 100)
      : 0;

  const waveStartPct =
    current && totalDurationS > 0 ? Math.max(0, (current.start_ms / 1000 / totalDurationS) * 100) : 0;
  const waveWidthPct =
    current && totalDurationS > 0
      ? Math.max(0.8, ((current.end_ms - current.start_ms) / 1000 / totalDurationS) * 100)
      : 0;
  const playProgressPct =
    totalDurationS > 0 ? Math.min(100, (currentTimeS / totalDurationS) * 100) : 0;

  const filteredLockedSegments = useMemo(() => {
    const list = overviewQuery.data?.locked_segments ?? [];
    if (lockedAudioFilter === "all") return list;
    return list.filter((s) => s.audio_id === lockedAudioFilter);
  }, [overviewQuery.data?.locked_segments, lockedAudioFilter]);

  const eligibleReassignReviewers = useMemo(() => {
    const workloads = overviewQuery.data?.reviewer_workloads ?? [];
    if (!reassignBatch) return workloads;
    return workloads.filter((w) => w.user_id !== reassignBatch.editor_id);
  }, [overviewQuery.data?.reviewer_workloads, reassignBatch]);

  const reviewerCandidates = overviewQuery.data?.reviewer_workloads ?? [];
  const dispatchFiles = overviewQuery.data?.dispatch_files ?? [];
  const annotatorProgressRows = overviewQuery.data?.annotator_progress ?? [];

  const toggleReviewer = (userId: string) => {
    setSelectedReviewerIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };

  const toggleExpandDispatchFile = (audioId: string) => {
    setExpandedDispatchAudioKeys((prev) =>
      prev.includes(audioId) ? prev.filter((k) => k !== audioId) : [...prev, audioId],
    );
  };

  const selectedReviewerSummary = useMemo(() => {
    if (selectedReviewerIds.length !== 1) return "";
    const found = reviewerCandidates.find((w) => w.user_id === selectedReviewerIds[0]);
    return found ? shortDisplayName(found.full_name, found.email) : "";
  }, [selectedReviewerIds, reviewerCandidates]);

  const targetDispatchFiles = useMemo(() => {
    if (selectedDispatchAudioKeys.length === 0) return dispatchFiles;
    const set = new Set(selectedDispatchAudioKeys.map(String));
    return dispatchFiles.filter((f) => set.has(f.audio_id));
  }, [dispatchFiles, selectedDispatchAudioKeys]);

  const targetDispatchCount = useMemo(() => {
    return targetDispatchFiles.reduce(
      (sum, f) =>
        sum + (dispatchScope === "in_review" ? f.in_review_count : f.labeled_eligible_count),
      0,
    );
  }, [targetDispatchFiles, dispatchScope]);

  const canAutoDispatch = selectedReviewerIds.length > 0 && targetDispatchCount > 0;

  const batchStats = current?.batch_stats;
  const rejectRateColor = !batchStats
    ? "default"
    : batchStats.escalated_100pct
      ? "error"
      : batchStats.reject_rate_pct >= batchStats.reject_threshold_pct * 0.75
        ? "warning"
        : "default";

  return (
    <Space direction="vertical" size={14} style={{ width: "100%" }}>
      <audio
        ref={audioRef}
        src={mediaQuery.data?.audio_url}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTimeS(t);
          if (segEndRef.current > 0 && t >= segEndRef.current) {
            e.currentTarget.pause();
          }
        }}
      />

      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Tabs
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k as "queue" | "overview")}
          tabBarExtraContent={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={queueQuery.isFetching || overviewQuery.isFetching}
              onClick={() => {
                queueQuery.refetch();
                if (isAdmin) overviewQuery.refetch();
              }}
            >
              Làm mới
            </Button>
          }
          items={[
            {
              key: "queue",
              label: `Chờ duyệt (${pendingTotal})`,
              children: queueQuery.isLoading ? (
                <PageSkeleton variant="editor" compact trackSuspense={false} />
              ) : queueQuery.isError ? (
                <Alert type="error" showIcon message={(queueQuery.error as Error).message} />
              ) : allItems.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="Hiện chưa có đoạn nào chờ duyệt chéo dành cho bạn."
                />
              ) : (
                <Space direction="vertical" size={12} style={{ width: "100%" }}>
                  {/* Context Toolbar */}
                  <div className="page-bar">
                    <Space wrap size={8}>
                      <Select
                        aria-label="Chọn file cần duyệt"
                        value={selectedAudioId}
                        onChange={setSelectedAudioId}
                        style={{ width: 250 }}
                        options={[
                          {
                            value: "all",
                            label: `Tất cả file (${pendingTotal} chờ · ${reviewedItems.length} đã review)`,
                          },
                          ...fileSummaries.map((f) => ({
                            value: f.audio_id,
                            label: `${f.audio_name} (${f.pending_count} chờ · ${f.approved_count + f.rejected_count} đã review)`,
                          })),
                        ]}
                      />
                      <Segmented<QueueFilter>
                        value={queueFilter}
                        onChange={setQueueFilter}
                        options={[
                          { label: `Tất cả (${allItems.length})`, value: "all" },
                          { label: `Chờ duyệt (${pendingItems.length})`, value: "pending" },
                          { label: "Ưu tiên Đỏ", value: "red" },
                          { label: "Có sửa", value: "edited" },
                          { label: `Đã review (${reviewedItems.length})`, value: "reviewed" },
                        ]}
                      />
                      {batchStats && (
                        <Tooltip title="Tỉ lệ Reject tính riêng cho cụm (file, Annotator) hiện tại. Vượt ngưỡng sẽ tự động kéo 100% đoạn còn lại của Annotator đó lên duyệt.">
                          <Tag color={rejectRateColor} style={{ marginInlineEnd: 0 }}>
                            Tỉ lệ trả lại:{" "}
                            <span className="mono">
                              {batchStats.reject_rate_pct}% / {batchStats.reject_threshold_pct}%
                            </span>
                            {batchStats.escalated_100pct ? " · Duyệt 100%" : ""}
                          </Tag>
                        </Tooltip>
                      )}
                    </Space>

                    <Space size={10}>
                      <Space size={6}>
                        <Progress
                          percent={progressPct}
                          showInfo={false}
                          style={{ width: 90, marginBottom: 0 }}
                          strokeColor="var(--color-primary)"
                        />
                        <span className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                          Đã duyệt {completedTotal}/{completedTotal + pendingTotal}
                        </span>
                      </Space>
                      <Button
                        icon={<LeftOutlined />}
                        disabled={currentIdx <= 0}
                        aria-label="Đoạn trước"
                        onClick={() => setSelectedSegId(visibleItems[currentIdx - 1].segment_id)}
                      />
                      <Button
                        icon={<RightOutlined />}
                        disabled={currentIdx >= visibleItems.length - 1}
                        aria-label="Đoạn tiếp"
                        onClick={() => setSelectedSegId(visibleItems[currentIdx + 1].segment_id)}
                      />
                    </Space>
                  </div>

                  {/* Waveform Bar */}
                  <div
                    role="region"
                    aria-label="Waveform file audio đang duyệt"
                    style={{
                      position: "relative",
                      height: 60,
                      display: "flex",
                      alignItems: "center",
                      gap: 1.5,
                      padding: "6px 10px",
                      background: "#F8FAFC",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--color-border)",
                      overflow: "hidden",
                    }}
                  >
                    {current && (
                      <div
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          top: 0,
                          bottom: 0,
                          left: `${waveStartPct}%`,
                          width: `${waveWidthPct}%`,
                          background: "rgba(8, 145, 178, 0.22)",
                          borderLeft: "2px solid var(--color-primary)",
                          borderRight: "2px solid var(--color-primary)",
                          pointerEvents: "none",
                        }}
                      />
                    )}
                    <div
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${playProgressPct}%`,
                        width: 2,
                        background: "#DC2626",
                        pointerEvents: "none",
                      }}
                    />
                    {peaks.length > 0 ? (
                      peaks.map((amp, i) => (
                        <span
                          key={i}
                          aria-hidden="true"
                          style={{
                            flex: 1,
                            height: `${Math.max(8, Math.round(amp * 100))}%`,
                            background: "#64748B",
                            borderRadius: 2,
                            zIndex: 1,
                          }}
                        />
                      ))
                    ) : (
                      <Typography.Text type="secondary" style={{ fontSize: 12, margin: "0 auto" }}>
                        Đang tải waveform...
                      </Typography.Text>
                    )}
                  </div>

                  {/* Two-column Review Workspace */}
                  <Row gutter={[12, 12]}>
                    <Col xs={24} lg={7}>
                      <div style={{ display: "grid", gap: 6, maxHeight: 580, overflowY: "auto" }}>
                        {visiblePending.map((item) => {
                          const active = item.segment_id === current?.segment_id;
                          const palette = getAnnotatorColor(item.editor_id ?? "unknown");
                          const edited = item.verdict === "incorrect" || (item.wer_vs_final ?? 0) > 0;
                          return (
                            <button
                              key={item.segment_id}
                              type="button"
                              onClick={() => setSelectedSegId(item.segment_id)}
                              style={{
                                width: "100%",
                                textAlign: "left",
                                padding: "8px 10px",
                                borderRadius: "var(--radius-sm)",
                                border: active
                                  ? "1.5px solid var(--color-primary)"
                                  : "1px solid var(--color-border)",
                                background: active ? "var(--color-primary-tint)" : "#FFFFFF",
                                cursor: "pointer",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  className={`priority-dot priority-dot--${item.priority}`}
                                  aria-hidden="true"
                                />
                                <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                                  #{item.seg_index}
                                </span>
                                <span className="mono" style={{ fontSize: 11.5, color: "var(--color-text-muted)" }}>
                                  {formatClock(item.start_ms / 1000)}–{formatClock(item.end_ms / 1000)}
                                </span>
                                <Tag
                                  color={edited ? "warning" : "success"}
                                  style={{ marginLeft: "auto", marginInlineEnd: 0, fontSize: 11 }}
                                >
                                  {edited ? "Đã sửa" : "Giữ ASR"}
                                </Tag>
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  marginTop: 4,
                                  fontSize: 11.5,
                                  color: "var(--color-text-muted)",
                                }}
                              >
                                <span
                                  className="annotator-dot"
                                  style={{ background: palette.dot }}
                                  aria-hidden="true"
                                />
                                <span>{shortDisplayName(item.editor_name, item.editor_email)}</span>
                                <span>·</span>
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {item.audio_name}
                                </span>
                              </div>
                            </button>
                          );
                        })}

                        {visibleReviewed.length > 0 && (
                          <>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                marginTop: visiblePending.length > 0 ? 8 : 0,
                                marginBottom: 2,
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: "var(--color-text-muted)",
                              }}
                            >
                              <span>Đã review ({visibleReviewed.length})</span>
                              <span
                                style={{
                                  flex: 1,
                                  height: 1,
                                  background: "var(--color-border)",
                                }}
                              />
                            </div>
                            {visibleReviewed.map((item) => {
                              const active = item.segment_id === current?.segment_id;
                              const palette = getAnnotatorColor(item.editor_id ?? "unknown");
                              const wasRejected = item.latest_review?.decision === "reject";
                              return (
                                <button
                                  key={item.segment_id}
                                  type="button"
                                  onClick={() => setSelectedSegId(item.segment_id)}
                                  style={{
                                    width: "100%",
                                    textAlign: "left",
                                    padding: "8px 10px",
                                    borderRadius: "var(--radius-sm)",
                                    border: active
                                      ? "1.5px solid var(--color-primary)"
                                      : "1px solid var(--color-border)",
                                    background: active ? "var(--color-primary-tint)" : "#F8FAFC",
                                    cursor: "pointer",
                                    opacity: active ? 1 : 0.88,
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <span
                                      className={`priority-dot priority-dot--${item.priority}`}
                                      aria-hidden="true"
                                    />
                                    <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                                      #{item.seg_index}
                                    </span>
                                    <span className="mono" style={{ fontSize: 11.5, color: "var(--color-text-muted)" }}>
                                      {formatClock(item.start_ms / 1000)}–{formatClock(item.end_ms / 1000)}
                                    </span>
                                    <Tooltip
                                      title={
                                        wasRejected
                                          ? `Đã Reject: ${item.latest_review?.reason ?? ""}`
                                          : "Đã Approve"
                                      }
                                    >
                                      <Tag
                                        color={wasRejected ? "warning" : "success"}
                                        style={{ marginLeft: "auto", marginInlineEnd: 0, fontSize: 11 }}
                                      >
                                        Đã review
                                      </Tag>
                                    </Tooltip>
                                  </div>
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      marginTop: 4,
                                      fontSize: 11.5,
                                      color: "var(--color-text-muted)",
                                    }}
                                  >
                                    <span
                                      className="annotator-dot"
                                      style={{ background: palette.dot }}
                                      aria-hidden="true"
                                    />
                                    <span>{shortDisplayName(item.editor_name, item.editor_email)}</span>
                                    <span>·</span>
                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {item.audio_name}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </>
                        )}
                      </div>
                    </Col>

                    <Col xs={24} lg={17}>
                      {current && (
                        <Card size="small" style={{ borderColor: "var(--color-border)" }}>
                          <Space direction="vertical" size={14} style={{ width: "100%" }}>
                            {/* Inline Playback Toolbar */}
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                padding: "6px 10px",
                                background: "#F8FAFC",
                                border: "1px solid var(--color-border)",
                                borderRadius: "var(--radius-sm)",
                              }}
                            >
                              <Space wrap size={6}>
                                <Button
                                  size="small"
                                  type={isPlaying ? "primary" : "default"}
                                  icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                                  disabled={!mediaQuery.data?.audio_url}
                                  onClick={togglePlay}
                                >
                                  {isPlaying ? "Dừng" : "Phát"}
                                </Button>
                                <Button
                                  size="small"
                                  icon={<StepBackwardOutlined />}
                                  disabled={!mediaQuery.data?.audio_url}
                                  onClick={() => playSegment(current, true)}
                                >
                                  Nghe lại
                                </Button>
                                <Button size="small" onClick={() => seekRelative(-2)}>
                                  -2s
                                </Button>
                                <Button size="small" onClick={() => seekRelative(2)}>
                                  +2s
                                </Button>
                                <Select
                                  size="small"
                                  aria-label="Tốc độ phát"
                                  value={playbackRate}
                                  onChange={setPlaybackRate}
                                  style={{ width: 72 }}
                                  options={[
                                    { value: 0.75, label: "0.75×" },
                                    { value: 1, label: "1×" },
                                    { value: 1.25, label: "1.25×" },
                                    { value: 1.5, label: "1.5×" },
                                    { value: 2, label: "2×" },
                                  ]}
                                />
                              </Space>
                              <span className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                                {formatClock(current.start_ms / 1000)}–{formatClock(current.end_ms / 1000)} /{" "}
                                {formatClock(totalDurationS)}
                              </span>
                            </div>

                            {/* Segment Context Header */}
                            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                              <span className="mono" style={{ fontWeight: 700, fontSize: 14 }}>
                                #{current.seg_index}
                              </span>
                              <span style={{ color: "var(--color-text-muted)" }}>·</span>
                              <span style={{ fontSize: 13 }}>
                                {current.speaker_local ?? `ch${current.channel}`}
                                {current.role ? ` (${current.role})` : ""}
                              </span>
                              <span style={{ color: "var(--color-text-muted)" }}>·</span>
                              <span style={{ fontSize: 13 }}>
                                Người sửa:{" "}
                                <strong>{current.editor_name || current.editor_email || "—"}</strong>
                              </span>
                              <Tag
                                color={current.verdict === "incorrect" ? "warning" : "success"}
                                style={{ marginInlineEnd: 0 }}
                              >
                                {current.verdict === "incorrect" ? "Sai – đã sửa" : "Đúng"}
                              </Tag>
                              {(current.error_types ?? []).map((err) => (
                                <Tag key={err} style={{ marginInlineEnd: 0 }}>
                                  {ERROR_LABEL_MAP[err] ?? err}
                                </Tag>
                              ))}
                              <Tag style={{ marginInlineEnd: 0 }}>
                                Ưu tiên {PRIORITY_TEXT[current.priority] ?? current.priority}
                              </Tag>
                            </div>

                            {isReviewedItem && current.latest_review && (
                              <Alert
                                type={current.latest_review.decision === "reject" ? "warning" : "success"}
                                showIcon
                                message={
                                  current.latest_review.decision === "reject"
                                    ? `Đã review (Reject) bởi ${current.latest_review.reviewer_name} · ${formatDateTimeVN(current.latest_review.created_at)}`
                                    : `Đã review (Approve) bởi ${current.latest_review.reviewer_name} · ${formatDateTimeVN(current.latest_review.created_at)}`
                                }
                                description={
                                  current.latest_review.reason
                                    ? `Lý do: ${current.latest_review.reason}`
                                    : undefined
                                }
                              />
                            )}

                            {!isReviewedItem && current.latest_review?.decision === "reject" && (
                              <Alert
                                type="warning"
                                showIcon
                                message={`Đoạn này từng bị Reject bởi ${current.latest_review.reviewer_name}: "${current.latest_review.reason ?? ""}"`}
                              />
                            )}

                            {/* Three-line Diff Panel: ASR / Annotator / Reviewer */}
                            <ReviewDiffPanel
                              asrText={current.asr_text}
                              llmText={current.llm_text}
                              asrSpoken={current.asr_spoken}
                              annotatorText={
                                current.annotator_text ?? current.current_text ?? current.asr_text
                              }
                              annotatorSpoken={
                                current.annotator_spoken ?? current.current_spoken
                              }
                              annotatorLabel={shortDisplayName(
                                current.editor_name,
                                current.editor_email,
                              )}
                              reviewerText={quickFixText}
                            />

                            {/* Metadata & Notes */}
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: 12 }}>
                              {(current.tags ?? []).map((t) => (
                                <Tag key={t} color={t === "thông tin cá nhân" ? "error" : "default"} style={{ marginInlineEnd: 0 }}>
                                  {t}
                                </Tag>
                              ))}
                              {typeof current.snr_db === "number" && (
                                <span className="mono" style={{ color: "var(--color-text-muted)" }}>
                                  SNR: {current.snr_db.toFixed(1)} dB
                                </span>
                              )}
                              {current.note && (
                                <Typography.Text type="secondary">
                                  Ghi chú: {current.note}
                                </Typography.Text>
                              )}
                            </div>

                            {/* Always-open Quick-Fix Input */}
                            <div>
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "space-between",
                                  alignItems: "center",
                                  gap: 8,
                                  marginBottom: 4,
                                }}
                              >
                                <label
                                  htmlFor="review-quick-fix-input"
                                  style={{ fontSize: 12.5, fontWeight: 600 }}
                                >
                                  Chỉnh sửa nhanh
                                </label>
                                {hasQuickFixChanges && (
                                  <Button
                                    size="small"
                                    type="link"
                                    style={{ padding: 0, height: "auto", fontSize: 12 }}
                                    onClick={() =>
                                      setQuickFixText(current.current_text ?? current.asr_text ?? "")
                                    }
                                  >
                                    Hoàn tác
                                  </Button>
                                )}
                              </div>
                              <Input.TextArea
                                id="review-quick-fix-input"
                                rows={2}
                                readOnly={isReviewedItem}
                                value={quickFixText}
                                onChange={(e) => setQuickFixText(e.target.value)}
                              />
                            </div>

                            {/* Decision & Reject Reason Box */}
                            {isReviewedItem ? (
                              <div
                                style={{
                                  padding: "10px 14px",
                                  background: "#F8FAFC",
                                  border: "1px solid var(--color-border)",
                                  borderRadius: "var(--radius-sm)",
                                  display: "flex",
                                  justifyContent: "space-between",
                                  alignItems: "center",
                                  flexWrap: "wrap",
                                  gap: 8,
                                }}
                              >
                                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                                  Chế độ xem lại (Đã review) — bạn vẫn có thể nghe lại audio và kiểm tra diff 3 dòng.
                                </Typography.Text>
                                {isAdmin && current.status === "approved" && (
                                  <Popconfirm
                                    title={`Mở khóa đoạn #${current.seg_index} về Đang sửa?`}
                                    okText="Mở khóa"
                                    cancelText="Hủy"
                                    onConfirm={() => reopenMutation.mutate(current.segment_id)}
                                  >
                                    <Button
                                      size="small"
                                      icon={<UnlockOutlined />}
                                      loading={reopenMutation.isPending}
                                    >
                                      Mở lại
                                    </Button>
                                  </Popconfirm>
                                )}
                              </div>
                            ) : (
                            <div
                              style={{
                                padding: "12px 14px",
                                background: "#F8FAFC",
                                border: "1px solid var(--color-border)",
                                borderRadius: "var(--radius-sm)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 10,
                              }}
                            >
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                                <span style={{ fontSize: 12, color: "var(--color-text-muted)", fontWeight: 600 }}>
                                  Lỗi thường gặp:
                                </span>
                                {REJECT_REASON_CHIPS.map((chip) => {
                                  const pressed = rejectReason
                                    .split(";")
                                    .map((s) => s.trim())
                                    .includes(chip);
                                  return (
                                    <button
                                      key={chip}
                                      type="button"
                                      className="chip-btn chip-btn--danger"
                                      aria-pressed={pressed}
                                      onClick={() => appendReasonChip(chip)}
                                    >
                                      {chip}
                                    </button>
                                  );
                                })}
                              </div>

                              <div>
                                <label
                                  htmlFor="review-reject-reason"
                                  style={{ fontSize: 12.5, fontWeight: 600, display: "block", marginBottom: 4 }}
                                >
                                  Lý do trả lại
                                </label>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-start" }}>
                                  <div style={{ flex: 1, minWidth: 220 }}>
                                    <Input
                                      id="review-reject-reason"
                                      placeholder="Ví dụ: nghe lại 0:09, thiếu từ đệm cuối câu"
                                      value={rejectReason}
                                      status={reasonError ? "error" : undefined}
                                      onChange={(e) => {
                                        setRejectReason(e.target.value);
                                        if (reasonError) setReasonError(null);
                                      }}
                                    />
                                    {reasonError && (
                                      <div style={{ color: "var(--color-destructive)", fontSize: 12, marginTop: 4 }}>
                                        {reasonError}
                                      </div>
                                    )}
                                  </div>
                                  <Space size={8}>
                                    <Button
                                      className="review-approve-btn"
                                      icon={<CheckOutlined />}
                                      loading={
                                        decisionMutation.isPending &&
                                        decisionMutation.variables?.decision === "approve"
                                      }
                                      onClick={handleApprove}
                                    >
                                      {hasQuickFixChanges ? "Lưu & Duyệt" : "Duyệt"}
                                      <span className="kbd-hint">A</span>
                                    </Button>
                                    <Button
                                      danger
                                      className="review-reject-btn"
                                      icon={<CloseOutlined />}
                                      loading={
                                        decisionMutation.isPending &&
                                        decisionMutation.variables?.decision === "reject"
                                      }
                                      onClick={handleReject}
                                    >
                                      Trả lại
                                      <span className="kbd-hint">R</span>
                                    </Button>
                                  </Space>
                                </div>
                              </div>

                              {nextItem && (
                                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                  Tiếp theo:{" "}
                                  <strong className="mono">#{nextItem.seg_index}</strong> ·{" "}
                                  {nextItem.speaker_local ?? `ch${nextItem.channel}`} ·{" "}
                                  {nextItem.verdict === "incorrect"
                                    ? "Annotator có sửa text"
                                    : "Khớp ASR, bấm A để duyệt nhanh"}
                                </Typography.Text>
                              )}
                            </div>
                            )}
                          </Space>
                        </Card>
                      )}
                    </Col>
                  </Row>
                </Space>
              ),
            },
            ...(isAdmin
              ? [
                  {
                    key: "overview",
                    label: "Phân công duyệt",
                    children: overviewQuery.isLoading ? (
                      <PageSkeleton variant="table" compact trackSuspense={false} />
                    ) : overviewQuery.isError ? (
                      <Alert type="error" showIcon message={(overviewQuery.error as Error).message} />
                    ) : (
                      <Space direction="vertical" size={18} style={{ width: "100%" }}>
                        {/* Section 1: Segment-first Review Dispatch */}
                        <div>
                          <Typography.Title level={5} style={{ marginTop: 0, marginBottom: 8 }}>
                            Giao đoạn duyệt
                          </Typography.Title>
                          <div className="assign-bar" style={{ marginBottom: 10 }}>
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
                                <TeamOutlined
                                  aria-hidden="true"
                                  style={{ color: "var(--color-primary)" }}
                                />
                                <Typography.Text strong style={{ fontSize: 13 }}>
                                  Chọn Reviewer:
                                </Typography.Text>
                                {reviewerCandidates.length > 0 && (
                                  <>
                                    <Button
                                      size="small"
                                      type="link"
                                      style={{ padding: 0, height: "auto" }}
                                      onClick={() =>
                                        setSelectedReviewerIds(
                                          reviewerCandidates.map((w) => w.user_id),
                                        )
                                      }
                                    >
                                      Chọn tất cả
                                    </Button>
                                    {selectedReviewerIds.length > 0 && (
                                      <Button
                                        size="small"
                                        type="link"
                                        style={{ padding: 0, height: "auto" }}
                                        onClick={() => setSelectedReviewerIds([])}
                                      >
                                        Bỏ chọn
                                      </Button>
                                    )}
                                  </>
                                )}
                              </Space>

                              <Space wrap size={8}>
                                <Segmented
                                  value={dispatchScope}
                                  onChange={(v) =>
                                    setDispatchScope(v as "in_review" | "all_labeled")
                                  }
                                  options={[
                                    { label: "Chờ duyệt", value: "in_review" },
                                    { label: "Tất cả đã gán", value: "all_labeled" },
                                  ]}
                                />
                                <Button
                                  type="primary"
                                  icon={<TeamOutlined />}
                                  disabled={!canAutoDispatch}
                                  loading={dispatchMutation.isPending}
                                  onClick={() =>
                                    dispatchMutation.mutate({
                                      reviewer_ids: selectedReviewerIds,
                                      audio_ids: selectedDispatchAudioKeys.map(String),
                                      scope: dispatchScope,
                                    })
                                  }
                                >
                                  {selectedReviewerIds.length === 1 && targetDispatchCount > 0
                                    ? `Giao ${targetDispatchCount} đoạn → ${selectedReviewerSummary}`
                                    : selectedReviewerIds.length >= 2 && targetDispatchCount > 0
                                      ? `Chia đều ${targetDispatchCount} đoạn (${selectedReviewerIds.length} người)`
                                      : "Chia đều tự động"}
                                </Button>
                              </Space>
                            </div>

                            {reviewerCandidates.length === 0 ? (
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                Chưa có Reviewer hoặc Admin nào trong project.
                              </Typography.Text>
                            ) : (
                              <div
                                style={{
                                  display: "flex",
                                  flexWrap: "wrap",
                                  gap: 6,
                                  alignItems: "center",
                                }}
                              >
                                {reviewerCandidates.map((w) => {
                                  const orderIdx = selectedReviewerIds.indexOf(w.user_id);
                                  const isSelected = orderIdx !== -1;
                                  const palette = getAnnotatorColor(w.user_id);
                                  return (
                                    <Tooltip
                                      key={w.user_id}
                                      title={`${w.full_name} (${w.email}) · ${w.role === "admin" ? "Admin" : "Reviewer"} · Tích lũy ${w.cumulative_total_segments} đoạn (đã duyệt ${w.reviewed_count}, đang chờ ${w.open_in_review_count})`}
                                    >
                                      <button
                                        type="button"
                                        aria-pressed={isSelected}
                                        onClick={() => toggleReviewer(w.user_id)}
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
                                        <span>{w.full_name || w.email.split("@")[0]}</span>
                                        <span
                                          className="mono"
                                          style={{
                                            fontSize: 11,
                                            opacity: isSelected ? 0.92 : 0.72,
                                          }}
                                        >
                                          tích lũy {w.cumulative_total_segments} · chờ{" "}
                                          {w.open_in_review_count}
                                        </span>
                                      </button>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                            )}

                            <Typography.Text
                              role="status"
                              aria-live="polite"
                              type="secondary"
                              style={{ fontSize: 12 }}
                            >
                              {selectedReviewerIds.length === 0
                                ? "Chọn 1 hoặc nhiều Reviewer ở trên, rồi bấm Tự động chia đều hoặc mở rộng từng file để tích chọn đoạn cụ thể."
                                : targetDispatchCount === 0
                                  ? `Chưa có đoạn ${dispatchScope === "in_review" ? "chờ duyệt" : "đã gán nhãn"} nào trong ${selectedDispatchAudioKeys.length > 0 ? "các file đã chọn" : "project"}.`
                                  : `Sẽ cân bằng theo tổng tích lũy trên ${selectedDispatchAudioKeys.length > 0 ? `${selectedDispatchAudioKeys.length} file đã chọn` : "toàn project"} (${targetDispatchCount} đoạn) và tự tránh giao tự duyệt.`}
                            </Typography.Text>
                          </div>

                          <Table<ReviewFileDispatchRow>
                            size="small"
                            rowKey="audio_id"
                            dataSource={dispatchFiles}
                            pagination={{ pageSize: 8, showSizeChanger: false }}
                            locale={{ emptyText: "Chưa có file nào có đoạn cắt để điều phối duyệt." }}
                            rowSelection={{
                              selectedRowKeys: selectedDispatchAudioKeys,
                              onChange: setSelectedDispatchAudioKeys,
                            }}
                            expandable={{
                              expandedRowKeys: expandedDispatchAudioKeys,
                              onExpandedRowsChange: (keys) =>
                                setExpandedDispatchAudioKeys([...keys]),
                              expandedRowRender: (record) => (
                                <ReviewFileSegmentsExpandPanel
                                  projectId={activeProjectId ?? ""}
                                  audioId={record.audio_id}
                                  selectedReviewerIds={selectedReviewerIds}
                                  selectedReviewerSummary={selectedReviewerSummary}
                                  dispatching={dispatchMutation.isPending}
                                  onDispatchSegments={(segmentIds, reviewerIds) =>
                                    dispatchMutation.mutate({
                                      reviewer_ids: reviewerIds,
                                      segment_ids: segmentIds,
                                      audio_ids: [record.audio_id],
                                    })
                                  }
                                />
                              ),
                            }}
                            columns={[
                              {
                                title: "File & Annotator",
                                key: "file",
                                width: 240,
                                render: (_, row) => (
                                  <div>
                                    <div className="mono" style={{ fontWeight: 600 }}>
                                      {row.audio_name}
                                    </div>
                                    <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                                      {row.editors.length > 0
                                        ? row.editors.join(", ")
                                        : "Chưa có Annotator"}
                                    </div>
                                  </div>
                                ),
                              },
                              {
                                title: "Trạng thái đoạn",
                                key: "counts",
                                width: 270,
                                render: (_, row) => (
                                  <Space wrap size={4}>
                                    <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                                      Chờ: <span className="mono">{row.in_review_count}</span>
                                    </Tag>
                                    <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                                      Sẵn sàng:{" "}
                                      <span className="mono">
                                        {row.accepted_count + row.judged_editing_count}
                                      </span>
                                    </Tag>
                                    <Tag color="success" style={{ marginInlineEnd: 0 }}>
                                      Duyệt: <span className="mono">{row.approved_count}</span>
                                    </Tag>
                                    {row.unassigned_in_review_count > 0 && (
                                      <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                        Chưa giao:{" "}
                                        <span className="mono">
                                          {row.unassigned_in_review_count}
                                        </span>
                                      </Tag>
                                    )}
                                  </Space>
                                ),
                              },
                              {
                                title: "Đã phân công",
                                key: "alloc",
                                render: (_, row) => (
                                  <ReviewAllocationBar
                                    totalSegments={row.total_segments}
                                    allocations={row.reviewer_allocations ?? []}
                                    unassignedInReviewCount={row.unassigned_in_review_count}
                                    onInspect={() => toggleExpandDispatchFile(row.audio_id)}
                                  />
                                ),
                              },
                              {
                                title: "",
                                key: "expand",
                                width: 110,
                                align: "right",
                                render: (_, row) => (
                                  <Button
                                    size="small"
                                    onClick={() => toggleExpandDispatchFile(row.audio_id)}
                                  >
                                    {expandedDispatchAudioKeys.includes(row.audio_id)
                                      ? "Thu gọn"
                                      : "Chọn đoạn"}
                                  </Button>
                                ),
                              },
                            ]}
                          />
                        </div>

                        {/* Section 2: Scoped Review Progress (Reviewer / Annotator) */}
                        <div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 8,
                              marginBottom: 8,
                            }}
                          >
                            <Typography.Title level={5} style={{ margin: 0 }}>
                              Tiến độ duyệt
                            </Typography.Title>
                            <Segmented
                              value={progressView}
                              onChange={(v) => setProgressView(v as "reviewer" | "annotator")}
                              options={[
                                { label: "Theo Reviewer", value: "reviewer" },
                                { label: "Theo Annotator", value: "annotator" },
                              ]}
                            />
                          </div>

                          {progressView === "reviewer" ? (
                            <Table
                              size="small"
                              pagination={false}
                              rowKey="user_id"
                              dataSource={overviewQuery.data?.reviewer_workloads ?? []}
                              locale={{
                                emptyText: "Chưa có Reviewer hoặc Admin nào trong project.",
                              }}
                              columns={[
                                {
                                  title: "Reviewer",
                                  key: "user",
                                  width: 220,
                                  render: (_, row) => (
                                    <div>
                                      <div style={{ fontWeight: 600 }}>{row.full_name}</div>
                                      <div
                                        className="mono"
                                        style={{
                                          fontSize: 11.5,
                                          color: "var(--color-text-muted)",
                                        }}
                                      >
                                        {row.email}
                                      </div>
                                    </div>
                                  ),
                                },
                                {
                                  title: "Vai trò",
                                  dataIndex: "role",
                                  key: "role",
                                  width: 100,
                                  render: (r: string) => (
                                    <Tag color={r === "admin" ? "cyan" : "gold"}>
                                      {r === "admin" ? "Admin" : "Reviewer"}
                                    </Tag>
                                  ),
                                },
                                {
                                  title: "File phụ trách",
                                  key: "files",
                                  render: (_, row) => {
                                    const files = row.files ?? [];
                                    if (files.length === 0) {
                                      return (
                                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                          Chưa có file
                                        </Typography.Text>
                                      );
                                    }
                                    return (
                                      <Space wrap size={4}>
                                        {files.map((f) => {
                                          const ranges = (f.segment_ranges ?? []).join(", ");
                                          return (
                                            <Tooltip
                                              key={f.audio_id}
                                              title={`${f.audio_name}${ranges ? ` (${ranges})` : ""} · Đã duyệt ${f.approved_count} · Chờ ${f.assigned_in_review_count} · Reject ${f.rejected_count}`}
                                            >
                                              <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                                                <span className="mono">{f.audio_name}</span>{" "}
                                                <strong className="mono">
                                                  {f.approved_count}/{f.total_segments}
                                                </strong>
                                                {ranges && (
                                                  <span
                                                    className="mono"
                                                    style={{ opacity: 0.78, marginLeft: 4 }}
                                                  >
                                                    ({ranges})
                                                  </span>
                                                )}
                                              </Tag>
                                            </Tooltip>
                                          );
                                        })}
                                      </Space>
                                    );
                                  },
                                },
                                {
                                  title: "Tích lũy",
                                  dataIndex: "cumulative_total_segments",
                                  key: "cumulative_total_segments",
                                  align: "right",
                                  width: 105,
                                  render: (v: number) => (
                                    <strong className="mono">{v} đoạn</strong>
                                  ),
                                },
                                {
                                  title: "Đã duyệt",
                                  dataIndex: "reviewed_count",
                                  key: "reviewed_count",
                                  align: "right",
                                  width: 95,
                                  render: (v: number) => <span className="mono">{v} đoạn</span>,
                                },
                                {
                                  title: "Đang chờ",
                                  dataIndex: "open_in_review_count",
                                  key: "open_in_review_count",
                                  align: "right",
                                  width: 95,
                                  render: (v: number) => <span className="mono">{v} đoạn</span>,
                                },
                                {
                                  title: "Tỉ lệ Reject",
                                  dataIndex: "reject_rate_pct",
                                  key: "reject_rate_pct",
                                  align: "right",
                                  width: 100,
                                  render: (v: number) => <span className="mono">{v}%</span>,
                                },
                              ]}
                            />
                          ) : (
                            <Table<AnnotatorProgressRow>
                              size="small"
                              pagination={{ pageSize: 10, showSizeChanger: false }}
                              rowKey="user_id"
                              dataSource={annotatorProgressRows}
                              locale={{
                                emptyText: "Chưa có Annotator nào có file đang/đã duyệt.",
                              }}
                              columns={[
                                {
                                  title: "Annotator",
                                  key: "user",
                                  width: 220,
                                  render: (_, row) => (
                                    <div>
                                      <div style={{ fontWeight: 600 }}>{row.full_name}</div>
                                      <div
                                        className="mono"
                                        style={{
                                          fontSize: 11.5,
                                          color: "var(--color-text-muted)",
                                        }}
                                      >
                                        {row.email}
                                      </div>
                                    </div>
                                  ),
                                },
                                {
                                  title: "File đã gửi duyệt",
                                  key: "files",
                                  render: (_, row) => (
                                    <div
                                      style={{
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: 6,
                                      }}
                                    >
                                      {(row.files ?? []).map((f) => (
                                        <div
                                          key={f.audio_id}
                                          style={{
                                            display: "flex",
                                            flexWrap: "wrap",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            gap: 6,
                                            padding: "4px 8px",
                                            background: "#F8FAFC",
                                            border: "1px solid var(--color-border)",
                                            borderRadius: "var(--radius-sm)",
                                          }}
                                        >
                                          <Space wrap size={4}>
                                            <span
                                              className="mono"
                                              style={{ fontWeight: 600, fontSize: 12 }}
                                            >
                                              {f.audio_name}
                                            </span>
                                            <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                                              Chờ: {f.in_review_count}
                                            </Tag>
                                            <Tag color="success" style={{ marginInlineEnd: 0 }}>
                                              Duyệt: {f.approved_count}
                                            </Tag>
                                            {f.rejected_count > 0 && (
                                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                                Trả lại: {f.rejected_count}
                                              </Tag>
                                            )}
                                            {f.escalated_100pct && (
                                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                                Duyệt 100%
                                              </Tag>
                                            )}
                                            {(f.reviewers ?? []).map((rv) => (
                                              <Tag
                                                key={rv.reviewer_id}
                                                color="cyan"
                                                style={{ marginInlineEnd: 0 }}
                                              >
                                                {shortDisplayName(
                                                  rv.reviewer_name,
                                                  rv.reviewer_email,
                                                )}{" "}
                                                ({rv.approved_count ?? 0}/{rv.segment_count})
                                              </Tag>
                                            ))}
                                            {f.unassigned_in_review_count > 0 && (
                                              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                                Chưa giao ({f.unassigned_in_review_count})
                                              </Tag>
                                            )}
                                          </Space>
                                          {f.in_review_count > 0 && (
                                            <Button
                                              size="small"
                                              icon={<SwapOutlined />}
                                              onClick={() => {
                                                setReassignBatch({
                                                  audio_id: f.audio_id,
                                                  audio_name: f.audio_name,
                                                  editor_id: row.user_id,
                                                  editor_name: row.full_name,
                                                  reviewers: f.reviewers ?? [],
                                                });
                                                setReassignReviewerIds(
                                                  (f.reviewers ?? []).map((rv) => rv.reviewer_id),
                                                );
                                              }}
                                            >
                                              Đổi Reviewer
                                            </Button>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  ),
                                },
                                {
                                  title: "Tỉ lệ Reject",
                                  dataIndex: "reject_rate_pct",
                                  key: "reject_rate_pct",
                                  align: "right",
                                  width: 105,
                                  render: (v: number) => (
                                    <span className="mono" style={{ fontWeight: 600 }}>
                                      {v}%
                                    </span>
                                  ),
                                },
                              ]}
                            />
                          )}
                        </div>

                        {/* Section 3: Reopen Locked Segments */}
                        <div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 8,
                              marginBottom: 8,
                            }}
                          >
                            <Typography.Title level={5} style={{ margin: 0 }}>
                              Đoạn đã khóa
                            </Typography.Title>
                            <Select
                              aria-label="Lọc đoạn khóa theo file"
                              value={lockedAudioFilter}
                              onChange={setLockedAudioFilter}
                              style={{ width: 220 }}
                              options={[
                                { value: "all", label: "Tất cả file" },
                                ...Array.from(
                                  new Map(
                                    (overviewQuery.data?.locked_segments ?? []).map((s) => [
                                      s.audio_id,
                                      s.audio_name,
                                    ]),
                                  ).entries(),
                                ).map(([id, name]) => ({ value: id, label: name })),
                              ]}
                            />
                          </div>
                          <Table
                            size="small"
                            pagination={{ pageSize: 8 }}
                            rowKey="segment_id"
                            dataSource={filteredLockedSegments}
                            locale={{ emptyText: "Chưa có đoạn approved/accepted nào." }}
                            columns={[
                              {
                                title: "Đoạn & File",
                                key: "seg",
                                width: 210,
                                render: (_, row) => (
                                  <div>
                                    <span className="mono" style={{ fontWeight: 700 }}>
                                      #{row.seg_index}
                                    </span>{" "}
                                    <span className="mono" style={{ fontSize: 11.5, color: "var(--color-text-muted)" }}>
                                      {formatClock(row.start_ms / 1000)}–{formatClock(row.end_ms / 1000)}
                                    </span>
                                    <div className="mono" style={{ fontSize: 11.5, color: "var(--color-text-muted)" }}>
                                      {row.audio_name}
                                    </div>
                                  </div>
                                ),
                              },
                              {
                                title: "Nội dung hiện tại",
                                dataIndex: "current_text",
                                key: "current_text",
                                render: (val?: string | null) => (
                                  <Typography.Text ellipsis={{ tooltip: val ?? "" }} style={{ maxWidth: 340 }}>
                                    {val || "—"}
                                  </Typography.Text>
                                ),
                              },
                              {
                                title: "Trạng thái",
                                dataIndex: "status",
                                key: "status",
                                width: 115,
                                render: (st: string) => (
                                  <Tag color={st === "approved" ? "success" : "cyan"} style={{ marginInlineEnd: 0 }}>
                                    {st === "approved" ? "Đã duyệt" : "Chấp nhận"}
                                  </Tag>
                                ),
                              },
                              {
                                title: "Duyệt lúc (GMT+7)",
                                dataIndex: "latest_reviewed_at",
                                key: "latest_reviewed_at",
                                width: 165,
                                render: (v?: string | null) => (
                                  <span className="mono" style={{ fontSize: 12 }}>
                                    {formatDateTimeVN(v)}
                                  </span>
                                ),
                              },
                              {
                                title: "",
                                key: "reopen",
                                width: 110,
                                align: "right",
                                render: (_, row) => (
                                  <Popconfirm
                                    title={`Mở khóa đoạn #${row.seg_index} về Đang sửa?`}
                                    okText="Mở khóa"
                                    cancelText="Hủy"
                                    onConfirm={() => reopenMutation.mutate(row.segment_id)}
                                  >
                                    <Button
                                      size="small"
                                      icon={<UnlockOutlined />}
                                      loading={reopenMutation.isPending}
                                    >
                                      Mở lại
                                    </Button>
                                  </Popconfirm>
                                ),
                              },
                            ]}
                          />
                        </div>
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Card>

      <Modal
        title={
          reassignBatch
            ? `Đổi Reviewer: ${reassignBatch.audio_name} (${reassignBatch.editor_name})`
            : "Đổi Reviewer"
        }
        open={Boolean(reassignBatch)}
        onCancel={() => setReassignBatch(null)}
        onOk={() => {
          if (!reassignBatch || reassignReviewerIds.length === 0) return;
          reassignMutation.mutate({
            audio_id: reassignBatch.audio_id,
            editor_id: reassignBatch.editor_id,
            reviewer_ids: reassignReviewerIds,
          });
        }}
        okText="Lưu phân công duyệt"
        cancelText="Hủy"
        okButtonProps={{ disabled: reassignReviewerIds.length === 0 }}
        confirmLoading={reassignMutation.isPending}
      >
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            Chọn 1 hoặc nhiều Reviewer hợp lệ (hệ thống tự loại trừ Annotator đã sửa cụm này để
            chặn tự duyệt).
          </Typography.Text>
          <Select
            mode="multiple"
            style={{ width: "100%" }}
            placeholder="Chọn Reviewer..."
            value={reassignReviewerIds}
            onChange={setReassignReviewerIds}
            options={eligibleReassignReviewers.map((w) => ({
              value: w.user_id,
              label: `${w.full_name} (${w.role === "admin" ? "Admin" : "Reviewer"} · tích lũy ${w.cumulative_total_segments} đoạn)`,
            }))}
          />
        </Space>
      </Modal>
    </Space>
  );
}
