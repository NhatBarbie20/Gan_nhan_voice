import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  FolderOpenOutlined,
  LeftOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  SaveOutlined,
  SendOutlined,
  StepBackwardOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Progress,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { PageSkeleton } from "../components/PageSkeleton";
import {
  ERROR_TYPE_OPTIONS,
  SEGMENT_TAG_OPTIONS,
  SPEAKER_ROLE_OPTIONS,
} from "../constants/labeling";
import { useRolePreview } from "../context/RolePreviewContext";
import { formatDateTimeVN, formatTimeVN } from "../utils/datetime";
import { diffTranscriptWords } from "../utils/wordDiff";

type AudioFileDetail = components["schemas"]["AudioFileDetail"];
type AudioMediaResponse = components["schemas"]["AudioMediaResponse"];
type SubmitAudioResponse = components["schemas"]["SubmitAudioResponse"];

interface SegmentItem {
  id: string;
  audio_id: string;
  seg_index?: number;
  channel: number;
  speaker_local?: string | null;
  role?: string | null;
  vad_start_ms: number;
  vad_end_ms: number;
  start_ms: number;
  end_ms: number;
  status: string;
  priority: "red" | "yellow" | "green";
  asr_text?: string | null;
  llm_text?: string | null;
  current_text?: string | null;
  text_spoken?: string | null;
  tags: string[];
  note: string;
  verdict?: "correct" | "incorrect" | null;
  error_types: string[];
  work_ms: number;
  audio_metrics?: Record<string, number>;
  model_version?: string | null;
  version: number;
  latest_review_decision?: string | null;
  latest_review_reason?: string | null;
  latest_reviewer_name?: string | null;
  latest_reviewed_at?: string | null;
  needs_rework?: boolean;
}

type SegmentFilter = "all" | "red" | "pending" | "rejected";

const PRIORITY_TEXT: Record<string, string> = {
  red: "Đỏ",
  yellow: "Vàng",
  green: "Xanh",
};

function formatClock(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const d = Math.floor((safe % 1) * 10);
  return `${m}:${String(s).padStart(2, "0")}.${d}`;
}

function getSegNumber(seg: SegmentItem, fallbackIndex: number): number {
  return seg.seg_index && seg.seg_index > 0 ? seg.seg_index : fallbackIndex + 1;
}

function getSegBadge(seg: SegmentItem): { label: string; color: string } {
  if (seg.needs_rework) return { label: "Bị trả lại", color: "error" };
  if (seg.status === "discarded") return { label: "Loại bỏ", color: "error" };
  if (seg.status === "approved") return { label: "Đã duyệt", color: "success" };
  if (seg.status === "in_review") return { label: "Chờ duyệt", color: "processing" };
  if (seg.status === "accepted") return { label: "Chấp nhận", color: "cyan" };
  if (seg.verdict === "correct") return { label: "Đúng", color: "success" };
  if (seg.verdict === "incorrect") return { label: "Đã sửa", color: "warning" };
  if (seg.status === "editing") return { label: "Đang sửa", color: "processing" };
  return { label: "Chưa làm", color: "default" };
}

function isSegDone(seg: SegmentItem): boolean {
  if (seg.needs_rework) return false;
  return (
    seg.status === "discarded" ||
    seg.status === "accepted" ||
    seg.status === "approved" ||
    seg.status === "in_review" ||
    Boolean(seg.verdict)
  );
}

export default function EditorPage() {
  const { audioId: routeAudioId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProjectId: PROJECT_ID, notify } = useRolePreview();
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [filter, setFilter] = useState<SegmentFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [draftErrorTypes, setDraftErrorTypes] = useState<string[]>([]);
  const [speed, setSpeed] = useState(1.0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [lastSaved, setLastSaved] = useState("Chưa thay đổi");

  const audioListQuery = useQuery<AudioFileDetail[]>({
    queryKey: ["project-audio", PROJECT_ID],
    queryFn: () => apiFetch<AudioFileDetail[]>(`/projects/${PROJECT_ID}/audio`),
    retry: 1,
  });

  const allFiles = audioListQuery.data ?? [];
  const activeAudio = useMemo(() => {
    if (routeAudioId) {
      return allFiles.find((f) => f.id === routeAudioId) ?? null;
    }
    return allFiles.find((f) => (f.segment_count ?? 0) > 0) ?? allFiles[0] ?? null;
  }, [allFiles, routeAudioId]);

  const activeAudioId = activeAudio?.id ?? null;

  const segmentsQuery = useQuery<SegmentItem[]>({
    queryKey: ["audio-segments", activeAudioId],
    queryFn: () => apiFetch<SegmentItem[]>(`/audio/${activeAudioId}/segments`),
    enabled: Boolean(activeAudioId),
    retry: 1,
  });

  const mediaQuery = useQuery<AudioMediaResponse>({
    queryKey: ["audio-media", activeAudioId],
    queryFn: () => apiFetch<AudioMediaResponse>(`/audio/${activeAudioId}/media`),
    enabled: Boolean(activeAudioId),
    retry: 1,
  });

  const peaksQuery = useQuery<{ peaks: number[]; duration_s: number }>({
    queryKey: ["audio-peaks", activeAudioId],
    queryFn: () => apiFetch<{ peaks: number[]; duration_s: number }>(`/audio/${activeAudioId}/peaks`),
    enabled: Boolean(activeAudioId),
    retry: 1,
  });

  const segments = useMemo(() => segmentsQuery.data ?? [], [segmentsQuery.data]);

  // Reset playback and selection when switching files
  useEffect(() => {
    setSelectedId(null);
    setIsPlaying(false);
    setCurrentTimeSec(0);
    if (audioRef.current) {
      audioRef.current.pause();
    }
  }, [activeAudioId]);

  // Auto-select first segment once loaded
  useEffect(() => {
    if (segments.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !segments.some((s) => s.id === selectedId)) {
      setSelectedId(segments[0].id);
    }
  }, [segments, selectedId]);

  const currentIdx = useMemo(
    () => (selectedId ? Math.max(0, segments.findIndex((s) => s.id === selectedId)) : 0),
    [segments, selectedId],
  );
  const current = segments[currentIdx] ?? null;

  // Sync draft editor fields whenever active segment changes
  useEffect(() => {
    if (!current) {
      setDraftText("");
      setDraftNote("");
      setDraftErrorTypes([]);
      return;
    }
    setDraftText(current.current_text ?? current.asr_text ?? "");
    setDraftNote(current.note ?? "");
    setDraftErrorTypes(current.error_types ?? []);
  }, [current?.id, current?.version]);

  // Sync playback rate
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  const counts = useMemo(() => {
    const done = segments.filter(isSegDone).length;
    const red = segments.filter((s) => s.priority === "red").length;
    const rejected = segments.filter((s) => Boolean(s.needs_rework)).length;
    const pending = segments.length - done;
    return {
      total: segments.length,
      done,
      red,
      rejected,
      pending,
      pct: segments.length > 0 ? Math.round((done / segments.length) * 100) : 0,
    };
  }, [segments]);

  const visibleSegments = useMemo(() => {
    if (filter === "red") return segments.filter((s) => s.priority === "red");
    if (filter === "pending") return segments.filter((s) => !isSegDone(s));
    if (filter === "rejected") return segments.filter((s) => Boolean(s.needs_rework));
    return segments;
  }, [segments, filter]);

  const invalidateAll = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["audio-segments", activeAudioId] });
    await queryClient.invalidateQueries({ queryKey: ["project-audio", PROJECT_ID] });
    await queryClient.invalidateQueries({ queryKey: ["project-stats", PROJECT_ID] });
  }, [queryClient, activeAudioId]);

  const handleMutationError = useCallback(
    (err: Error, actionLabel: string) => {
      if (err.message.includes("Xung đột phiên bản") || err.message.includes("409")) {
        notify("error", `${actionLabel}: ${err.message}`);
        queryClient.invalidateQueries({ queryKey: ["audio-segments", activeAudioId] });
      } else {
        notify("error", `${actionLabel}: ${err.message}`);
      }
    },
    [notify, queryClient, activeAudioId],
  );

  const selectSegment = useCallback((seg: SegmentItem) => {
    setSelectedId(seg.id);
    const startSec = seg.start_ms / 1000;
    setCurrentTimeSec(startSec);
    if (audioRef.current) {
      audioRef.current.currentTime = startSec;
    }
  }, []);

  const advanceNext = useCallback(
    (list: SegmentItem[], fromId: string) => {
      const idx = list.findIndex((s) => s.id === fromId);
      const nextUnfinished = list.find((s, i) => i > idx && !isSegDone(s));
      const fallback = list[idx + 1] ?? list[idx];
      const target = nextUnfinished ?? fallback;
      if (target && target.id !== fromId) {
        selectSegment(target);
      }
    },
    [selectSegment],
  );

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !current || !mediaQuery.data?.audio_url) return;
    if (!el.paused) {
      el.pause();
      setIsPlaying(false);
      return;
    }
    const startSec = current.start_ms / 1000;
    const endSec = current.end_ms / 1000;
    if (el.currentTime < startSec || el.currentTime >= endSec) {
      el.currentTime = startSec;
    }
    el.playbackRate = speed;
    el.play()
      .then(() => setIsPlaying(true))
      .catch(() => {
        setIsPlaying(false);
        notify("warning", "Trình duyệt chặn tự động phát hoặc file audio chưa sẵn sàng.");
      });
  }, [current, mediaQuery.data?.audio_url, speed, notify]);

  const seekRelative = useCallback(
    (deltaSec: number) => {
      const el = audioRef.current;
      if (!el || !current) return;
      const minS = current.start_ms / 1000;
      const maxS = current.end_ms / 1000;
      const target = Math.min(maxS, Math.max(minS, el.currentTime + deltaSec));
      el.currentTime = target;
      setCurrentTimeSec(target);
    },
    [current],
  );

  const replaySegment = useCallback(() => {
    const el = audioRef.current;
    if (!el || !current || !mediaQuery.data?.audio_url) return;
    const startSec = current.start_ms / 1000;
    el.currentTime = startSec;
    setCurrentTimeSec(startSec);
    el.playbackRate = speed;
    el.play()
      .then(() => setIsPlaying(true))
      .catch(() => {
        setIsPlaying(false);
        notify("warning", "Trình duyệt chặn tự động phát hoặc file audio chưa sẵn sàng.");
      });
  }, [current, mediaQuery.data?.audio_url, speed, notify]);

  const liveDiff = useMemo(
    () => diffTranscriptWords(current?.asr_text ?? "", draftText),
    [current?.asr_text, draftText],
  );

  const handleAudioTimeUpdate = () => {
    const el = audioRef.current;
    if (!el) return;
    setCurrentTimeSec(el.currentTime);
    if (current && !el.paused && el.currentTime >= current.end_ms / 1000) {
      el.pause();
      setIsPlaying(false);
    }
  };

  const verdictMutation = useMutation({
    mutationFn: (vars: {
      seg: SegmentItem;
      verdict: "correct" | "incorrect";
      text: string;
      errorTypes: string[];
    }) =>
      apiFetch<SegmentItem>(`/segments/${vars.seg.id}/verdict`, {
        method: "POST",
        body: JSON.stringify({
          verdict: vars.verdict,
          text: vars.text,
          error_types: vars.errorTypes,
          version: vars.seg.version,
        }),
      }),
    onSuccess: async (_updated, vars) => {
      const stamp = formatTimeVN(new Date());
      setLastSaved(`Đã lưu ${stamp}`);
      const segNum = getSegNumber(vars.seg, currentIdx);
      notify(
        vars.verdict === "correct" ? "success" : "warning",
        vars.verdict === "correct"
          ? `Đoạn #${segNum}: đã chấm Đúng (quy tắc v3).`
          : `Đoạn #${segNum}: đã lưu bản sửa & chấm Sai ASR.`,
      );
      await invalidateAll();
      advanceNext(segments, vars.seg.id);
    },
    onError: (err: Error) => handleMutationError(err, "Không thể chấm verdict"),
  });

  const saveTranscriptMutation = useMutation({
    mutationFn: (vars: { seg: SegmentItem; text: string }) =>
      apiFetch<SegmentItem>(`/segments/${vars.seg.id}/transcript`, {
        method: "PUT",
        body: JSON.stringify({
          text: vars.text,
          version: vars.seg.version,
        }),
      }),
    onSuccess: async () => {
      const stamp = formatTimeVN(new Date());
      setLastSaved(`Đã lưu bản sửa ${stamp}`);
      notify("info", `Đã lưu transcript (${stamp})`);
      await invalidateAll();
    },
    onError: (err: Error) => handleMutationError(err, "Không thể lưu transcript"),
  });

  const patchSegmentMutation = useMutation({
    mutationFn: (vars: {
      seg: SegmentItem;
      patch: { tags?: string[]; note?: string; status?: "discarded" | "todo" | "editing" };
      advance?: boolean;
      successMsg?: string;
    }) =>
      apiFetch<SegmentItem>(`/segments/${vars.seg.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...vars.patch, version: vars.seg.version }),
      }),
    onSuccess: async (_updated, vars) => {
      const stamp = formatTimeVN(new Date());
      setLastSaved(`Đã cập nhật ${stamp}`);
      if (vars.successMsg) notify("info", vars.successMsg);
      await invalidateAll();
      if (vars.advance) advanceNext(segments, vars.seg.id);
    },
    onError: (err: Error) => handleMutationError(err, "Không thể cập nhật đoạn"),
  });

  const speakerRoleMutation = useMutation({
    mutationFn: (vars: { label: string; role: string }) =>
      apiFetch(`/audio/${activeAudioId}/speakers/${encodeURIComponent(vars.label)}`, {
        method: "PATCH",
        body: JSON.stringify({ role: vars.role }),
      }),
    onSuccess: async (_res, vars) => {
      notify("success", `Đã gán role "${vars.role}" cho ${vars.label}.`);
      await invalidateAll();
    },
    onError: (err: Error) => notify("error", `Lỗi gán role: ${err.message}`),
  });

  const submitMutation = useMutation({
    mutationFn: () =>
      apiFetch<SubmitAudioResponse>(`/audio/${activeAudioId}:submit`, { method: "POST" }),
    onSuccess: async (res) => {
      const reviewerSummary = (res.assigned_reviewers ?? [])
        .map((r) => `${r.reviewer_name} (${r.segment_count}đ)`)
        .join(", ");
      const msg =
        res.in_review_segments > 0
          ? `Đã nộp: ${res.accepted_segments} đoạn chấp nhận, ${res.in_review_segments} đoạn chuyển duyệt chéo${reviewerSummary ? ` → ${reviewerSummary}` : ""}.`
          : `Đã nộp file "${activeAudio?.name}" (${res.accepted_segments} đoạn chấp nhận)!`;
      notify("success", msg);
      await Promise.all([
        invalidateAll(),
        queryClient.invalidateQueries({ queryKey: ["review-queue", PROJECT_ID] }),
        queryClient.invalidateQueries({ queryKey: ["my-queue"] }),
      ]);
    },
    onError: (err: Error) => notify("error", err.message),
  });

  const handleCorrect = useCallback(() => {
    if (!current || verdictMutation.isPending) return;
    verdictMutation.mutate({
      seg: current,
      verdict: "correct",
      text: draftText,
      errorTypes: [],
    });
  }, [current, draftText, verdictMutation]);

  const handleIncorrect = useCallback(() => {
    if (!current || verdictMutation.isPending) return;
    verdictMutation.mutate({
      seg: current,
      verdict: "incorrect",
      text: draftText,
      errorTypes: draftErrorTypes,
    });
  }, [current, draftText, draftErrorTypes, verdictMutation]);

  const handleDiscard = useCallback(() => {
    if (!current || patchSegmentMutation.isPending) return;
    patchSegmentMutation.mutate({
      seg: current,
      patch: { status: "discarded" },
      advance: true,
      successMsg: `Đã loại bỏ đoạn #${getSegNumber(current, currentIdx)}.`,
    });
  }, [current, currentIdx, patchSegmentMutation]);

  const handleSaveDraft = useCallback(() => {
    if (!current || saveTranscriptMutation.isPending) return;
    saveTranscriptMutation.mutate({ seg: current, text: draftText });
  }, [current, draftText, saveTranscriptMutation]);

  const handleRoleChange = useCallback(
    (role: string) => {
      if (!current?.speaker_local) return;
      speakerRoleMutation.mutate({ label: current.speaker_local, role });
    },
    [current?.speaker_local, speakerRoleMutation],
  );

  // Keyboard shortcuts with preventDefault()
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = target?.tagName === "TEXTAREA" || target?.tagName === "INPUT";

      if (e.ctrlKey && e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.ctrlKey && e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        handleCorrect();
      } else if (e.ctrlKey && !e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        handleIncorrect();
      } else if (e.ctrlKey && e.key === "Delete") {
        e.preventDefault();
        handleDiscard();
      } else if (e.ctrlKey && e.key === "[") {
        e.preventDefault();
        seekRelative(-2);
      } else if (e.ctrlKey && e.key === "]") {
        e.preventDefault();
        seekRelative(2);
      } else if (e.ctrlKey && e.key === "ArrowUp") {
        e.preventDefault();
        setSpeed((s) => Math.min(2.0, Number((s + 0.25).toFixed(2))));
      } else if (e.ctrlKey && e.key === "ArrowDown") {
        e.preventDefault();
        setSpeed((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
      } else if (e.altKey && ["1", "2", "3"].includes(e.key) && !inField) {
        e.preventDefault();
        const roleOpt = SPEAKER_ROLE_OPTIONS[Number(e.key) - 1];
        if (roleOpt) handleRoleChange(roleOpt.label);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, handleCorrect, handleIncorrect, handleDiscard, seekRelative, handleRoleChange]);

  if (audioListQuery.isLoading) {
    return (
      <div style={{ display: "grid", placeItems: "center", minHeight: 260 }}>
        <Spin tip="Đang tải danh sách file..." />
      </div>
    );
  }

  if (audioListQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="Chưa kết nối được Backend API (:8000)"
        description={(audioListQuery.error as Error).message}
      />
    );
  }

  if (allFiles.length === 0) {
    return (
      <Card size="small" style={{ borderColor: "var(--color-border)" }}>
        <Empty
          description="Chưa có file audio/video nào trong project. Hãy upload hoặc quét Drop-zone để bắt đầu gán nhãn trên dữ liệu thật."
        >
          <Button type="primary" icon={<FolderOpenOutlined />} onClick={() => navigate("/files")}>
            Mở File &amp; Giao việc
          </Button>
        </Empty>
      </Card>
    );
  }

  const peaks = peaksQuery.data?.peaks ?? [];
  const totalDurS = activeAudio?.duration_s || peaksQuery.data?.duration_s || 1;
  const playProgressPct = Math.min(100, Math.max(0, (currentTimeSec / totalDurS) * 100));

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      {/* Hidden native audio element connected to real backend stream or MinIO presigned URL */}
      {mediaQuery.data?.audio_url && (
        <audio
          ref={audioRef}
          src={mediaQuery.data.audio_url}
          preload="metadata"
          onTimeUpdate={handleAudioTimeUpdate}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          style={{ display: "none" }}
        />
      )}

      {/* Header with file selector and live progress */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <Space wrap size={10}>
          <Select
            aria-label="Chọn file audio"
            value={activeAudioId ?? undefined}
            style={{ minWidth: 240 }}
            onChange={(id) => navigate(`/editor/${id}`)}
            options={allFiles.map((f) => ({
              value: f.id,
              label: `${f.name} (${f.segment_count ?? 0} đoạn)`,
            }))}
          />
          <Space size={8}>
            <Progress
              percent={counts.pct}
              size="small"
              style={{ width: 100, margin: 0 }}
              strokeColor="#0891B2"
              showInfo={false}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Xong {counts.done}/{counts.total}
            </Typography.Text>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {lastSaved}
          </Typography.Text>
        </Space>

        <Space wrap size={8}>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => invalidateAll()}
            loading={segmentsQuery.isFetching}
          >
            Làm mới
          </Button>
          <Button
            icon={<LeftOutlined />}
            disabled={!current || currentIdx === 0}
            onClick={() => current && selectSegment(segments[currentIdx - 1])}
            aria-label="Đoạn trước"
          />
          <Button
            icon={<RightOutlined />}
            disabled={!current || currentIdx >= segments.length - 1}
            onClick={() => current && selectSegment(segments[currentIdx + 1])}
            aria-label="Đoạn sau"
          />
          <Button
            icon={<SaveOutlined />}
            disabled={!current}
            loading={saveTranscriptMutation.isPending}
            onClick={handleSaveDraft}
          >
            Lưu
          </Button>
          <Button
            type="primary"
            icon={<SendOutlined />}
            disabled={segments.length === 0}
            loading={submitMutation.isPending}
            onClick={() => submitMutation.mutate()}
          >
            Nộp file{counts.pending > 0 ? ` (${counts.pending})` : ""}
          </Button>
        </Space>
      </div>

      {/* Real waveform peaks card (ultra-slim; controls unified in center card) */}
      <Card size="small" style={{ borderColor: "var(--color-border)" }} styles={{ body: { padding: 10 } }}>
        <div
          aria-label="Waveform"
          style={{
            position: "relative",
            height: 60,
            display: "flex",
            alignItems: "center",
            gap: 2,
            padding: "6px 10px",
            background: "#F8FAFC",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--color-border)",
            cursor: "pointer",
            overflow: "hidden",
          }}
          onClick={(e) => {
            const el = audioRef.current;
            if (!el || !totalDurS) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            const targetSec = ratio * totalDurS;
            el.currentTime = targetSec;
            setCurrentTimeSec(targetSec);
            const targetMs = targetSec * 1000;
            const hit = segments.find((s) => targetMs >= s.start_ms && targetMs <= s.end_ms);
            if (hit) setSelectedId(hit.id);
          }}
        >
          {current && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${(current.start_ms / 1000 / totalDurS) * 100}%`,
                width: `${Math.max(1, ((current.end_ms - current.start_ms) / 1000 / totalDurS) * 100)}%`,
                background: "rgba(8, 145, 178, 0.16)",
                borderLeft: "2px solid #0891B2",
                borderRight: "2px solid #0891B2",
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
              {peaksQuery.isLoading ? "Đang tải waveform..." : "Chưa có waveform."}
            </Typography.Text>
          )}
        </div>
      </Card>

      {segmentsQuery.isLoading ? (
        <PageSkeleton variant="editor" compact trackSuspense={false} />
      ) : segments.length === 0 ? (
        <Card size="small" style={{ borderColor: "var(--color-border)" }}>
          <Empty
            description={
              activeAudio?.status === "pending"
                ? "File này đang được pipeline xử lý. Hãy bấm Tải lại sau vài giây."
                : "Chưa có đoạn thoại nào (Silero VAD không phát hiện lời nói hoặc file chưa chạy xong VAD)."
            }
          >
            <Button onClick={() => navigate("/files")}>Xem tiến trình xử lý</Button>
          </Empty>
        </Card>
      ) : (
        <Row gutter={[12, 12]}>
          {/* Left: Real Segment list */}
          <Col xs={24} lg={6}>
            <Card
              size="small"
              title={`Danh sách đoạn (${visibleSegments.length})`}
              style={{ borderColor: "var(--color-border)", height: "100%" }}
            >
              <Segmented<SegmentFilter>
                block
                size="small"
                value={filter}
                onChange={setFilter}
                style={{ marginBottom: 10 }}
                options={[
                  { label: `Tất cả (${counts.total})`, value: "all" },
                  ...(counts.rejected > 0
                    ? [{ label: `Trả lại (${counts.rejected})`, value: "rejected" as const }]
                    : []),
                  { label: `Đỏ (${counts.red})`, value: "red" },
                  { label: `Chưa (${counts.pending})`, value: "pending" },
                ]}
              />
              <div style={{ display: "grid", gap: 6, maxHeight: 520, overflowY: "auto" }}>
                {visibleSegments.map((seg) => {
                  const segNum = getSegNumber(
                    seg,
                    segments.findIndex((s) => s.id === seg.id),
                  );
                  const active = seg.id === current?.id;
                  const badge = getSegBadge(seg);
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      onClick={() => selectSegment(seg)}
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
                        <span className={`priority-dot priority-dot--${seg.priority}`} aria-hidden="true" />
                        <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>
                          #{segNum} · {formatClock(seg.start_ms / 1000)}–{formatClock(seg.end_ms / 1000)}
                        </span>
                        <Tag color={badge.color} style={{ marginLeft: "auto", marginInlineEnd: 0, fontSize: 11 }}>
                          {badge.label}
                        </Tag>
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--color-text-muted)", marginTop: 3 }}>
                        {seg.speaker_local ?? `ch${seg.channel}`}
                        {seg.role ? ` · ${seg.role}` : ""} · {PRIORITY_TEXT[seg.priority] ?? seg.priority}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Card>
          </Col>

          {/* Center: Real ASR text + verdict workspace */}
          <Col xs={24} lg={12}>
            {current && (
              <Card size="small" style={{ borderColor: "var(--color-border)", height: "100%" }}>
                <Space direction="vertical" size={14} style={{ width: "100%" }}>
                  {current.needs_rework && (
                    <Alert
                      type="error"
                      showIcon
                      message={`Bị trả lại bởi ${current.latest_reviewer_name || "Reviewer"}${current.latest_reviewed_at ? ` (${formatDateTimeVN(current.latest_reviewed_at)})` : ""}`}
                      description={
                        current.latest_review_reason
                          ? `Lý do: "${current.latest_review_reason}". Hãy sửa hoặc nghe kỹ lại rồi bấm Đúng / Sai – đã sửa trước khi nộp lại.`
                          : "Hãy kiểm tra và chấm lại đoạn này trước khi nộp."
                      }
                    />
                  )}
                  {/* Inline quick playback strip right inside the editing card */}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 10px",
                      background: "#F8FAFC",
                      border: "1px solid var(--color-border)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    <Tooltip title="Phát / Dừng đoạn đang chọn (Ctrl+Space)">
                      <Button
                        size="small"
                        type={isPlaying ? "primary" : "default"}
                        icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                        disabled={!mediaQuery.data?.audio_url}
                        onClick={togglePlay}
                      >
                        {isPlaying ? "Dừng" : "Phát"}
                      </Button>
                    </Tooltip>
                    <Tooltip title="Nghe lại từ đầu đoạn">
                      <Button
                        size="small"
                        icon={<StepBackwardOutlined />}
                        disabled={!mediaQuery.data?.audio_url}
                        onClick={replaySegment}
                      >
                        Nghe lại
                      </Button>
                    </Tooltip>
                    <Button size="small" disabled={!mediaQuery.data?.audio_url} onClick={() => seekRelative(-2)}>
                      -2s
                    </Button>
                    <Button size="small" disabled={!mediaQuery.data?.audio_url} onClick={() => seekRelative(2)}>
                      +2s
                    </Button>
                    <Select
                      size="small"
                      aria-label="Tốc độ phát"
                      value={speed}
                      onChange={setSpeed}
                      style={{ width: 72 }}
                      options={[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((v) => ({
                        value: v,
                        label: `${String(v).replace(".", ",")}×`,
                      }))}
                    />
                    <span className="mono" style={{ fontSize: 12, color: "var(--color-text-muted)", marginLeft: "auto" }}>
                      {formatClock(currentTimeSec)} / {formatClock(totalDurS)}
                    </span>
                    <Tooltip title="Loại bỏ đoạn không phải tiếng nói (Ctrl+Delete)">
                      <Button
                        size="small"
                        danger
                        type="text"
                        icon={<DeleteOutlined />}
                        onClick={handleDiscard}
                        aria-label="Loại bỏ đoạn"
                      >
                        Bỏ đoạn
                      </Button>
                    </Tooltip>
                  </div>

                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                      <Typography.Text strong style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                        Gốc ASR
                      </Typography.Text>
                      <Space size={6} wrap>
                        {liveDiff.hasChanges && (
                          <>
                            {liveDiff.added > 0 && (
                              <Tag color="success" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                                +{liveDiff.added} thêm
                              </Tag>
                            )}
                            {liveDiff.replaced > 0 && (
                              <Tag color="warning" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                                ~{liveDiff.replaced} sửa
                              </Tag>
                            )}
                            {liveDiff.deleted > 0 && (
                              <Tag color="error" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                                -{liveDiff.deleted} xóa
                              </Tag>
                            )}
                            <Tag color="cyan" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                              WER ~{liveDiff.werPct}%
                            </Tag>
                          </>
                        )}
                        <Tag color={current.priority === "red" ? "error" : current.priority === "yellow" ? "warning" : "success"} style={{ marginInlineEnd: 0 }}>
                          {PRIORITY_TEXT[current.priority] ?? current.priority}
                        </Tag>
                      </Space>
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        padding: "8px 12px",
                        borderRadius: "var(--radius-sm)",
                        background: "#F8FAFC",
                        border: "1px solid var(--color-border)",
                        fontSize: 14,
                        lineHeight: 1.85,
                      }}
                    >
                      {current.asr_text ? (
                        <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "4px 6px" }}>
                          {liveDiff.tokens.map((tok, idx) => {
                            if (tok.op === "equal") {
                              return <span key={idx}>{tok.original}</span>;
                            }
                            if (tok.op === "insert") {
                              return (
                                <span key={idx} className="diff-add" title="Thêm từ mới">
                                  {tok.edited}
                                </span>
                              );
                            }
                            if (tok.op === "replace") {
                              return (
                                <span
                                  key={idx}
                                  className="diff-sub"
                                  title={`Sửa từ: ${tok.original} → ${tok.edited}`}
                                >
                                  <span className="diff-sub-old">{tok.original}</span>
                                  {" → "}
                                  {tok.edited}
                                </span>
                              );
                            }
                            return (
                              <span key={idx} className="diff-del" title="Đã xóa từ">
                                {tok.original}
                              </span>
                            );
                          })}
                        </span>
                      ) : (
                        <Typography.Text type="secondary">
                          Chưa có transcript ASR
                        </Typography.Text>
                      )}
                    </div>
                    {liveDiff.hasChanges && (
                      <Typography.Text type="secondary" style={{ fontSize: 11, display: "block", marginTop: 4 }}>
                        <span style={{ color: "var(--diff-add-text)", fontWeight: 600 }}>Xanh thêm</span>
                        {" · "}
                        <span style={{ color: "var(--diff-sub-text)", fontWeight: 600 }}>Vàng sửa</span>
                        {" · "}
                        <span style={{ color: "var(--diff-del-text)", fontWeight: 600 }}>Đỏ xóa</span>
                      </Typography.Text>
                    )}
                  </div>

                  {current.llm_text && (
                    <div>
                      <Typography.Text strong style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                        Gợi ý LLM
                      </Typography.Text>
                      <div
                        style={{
                          marginTop: 4,
                          padding: "8px 12px",
                          borderRadius: "var(--radius-sm)",
                          background: "#FFFFFF",
                          border: "1px solid var(--color-border)",
                          fontSize: 13,
                        }}
                      >
                        {current.llm_text}
                      </div>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="final-transcript-input"
                      style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text)" }}
                    >
                      Nội dung sửa
                    </label>
                    <Input.TextArea
                      id="final-transcript-input"
                      rows={3}
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      style={{ marginTop: 4, fontSize: 15 }}
                    />
                  </div>

                  <Space wrap size={10}>
                    <Tooltip title="Bản ASR không sai từ nào (Ctrl+Shift+Enter)">
                      <Button
                        type="default"
                        className="editor-verdict-btn"
                        icon={<CheckOutlined />}
                        loading={verdictMutation.isPending}
                        onClick={handleCorrect}
                        style={{ borderColor: "var(--priority-green)", color: "#15803D" }}
                      >
                        Đúng
                        <span className="kbd-hint">Ctrl+Shift+↵</span>
                      </Button>
                    </Tooltip>
                    <Tooltip title="Lưu bản chỉnh sửa và chấm ASR sai (Ctrl+Enter)">
                      <Button
                        danger
                        type="primary"
                        className="editor-verdict-btn"
                        icon={<CloseOutlined />}
                        loading={verdictMutation.isPending}
                        onClick={handleIncorrect}
                      >
                        Lưu sửa
                        <span className="kbd-hint" style={{ opacity: 0.85 }}>Ctrl+↵</span>
                      </Button>
                    </Tooltip>
                  </Space>

                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--color-text-muted)", marginBottom: 6 }}>
                      Loại lỗi ASR
                    </div>
                    <Space wrap size={6}>
                      {ERROR_TYPE_OPTIONS.map((err) => {
                        const active = draftErrorTypes.includes(err.key);
                        return (
                          <button
                            key={err.key}
                            type="button"
                            className="chip-btn chip-btn--danger"
                            aria-pressed={active}
                            onClick={() =>
                              setDraftErrorTypes((prev) =>
                                active ? prev.filter((k) => k !== err.key) : [...prev, err.key],
                              )
                            }
                          >
                            {err.label}
                          </button>
                        );
                      })}
                    </Space>
                  </div>
                </Space>
              </Card>
            )}
          </Col>

          {/* Right: Speaker role, tags, note */}
          <Col xs={24} lg={6}>
            {current && (
              <Card size="small" style={{ borderColor: "var(--color-border)", height: "100%" }}>
                <Space direction="vertical" size={14} style={{ width: "100%" }}>
                  <div>
                    <label htmlFor="speaker-role-select" style={{ fontSize: 12, fontWeight: 600 }}>
                      Vai trò {current.speaker_local ?? `ch${current.channel}`} (cả file)
                    </label>
                    <Select
                      id="speaker-role-select"
                      allowClear
                      placeholder="Chọn role..."
                      value={current.role ?? undefined}
                      onChange={(val) => val && handleRoleChange(val)}
                      loading={speakerRoleMutation.isPending}
                      style={{ width: "100%", marginTop: 4 }}
                      options={SPEAKER_ROLE_OPTIONS.map((opt) => ({
                        value: opt.label,
                        label: `${opt.label} (${opt.shortcut})`,
                      }))}
                    />
                  </div>

                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Nhãn đoạn</div>
                    <Space wrap size={6}>
                      {SEGMENT_TAG_OPTIONS.map((tag) => {
                        const active = (current.tags ?? []).includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className="chip-btn"
                            aria-pressed={active}
                            onClick={() =>
                              patchSegmentMutation.mutate({
                                seg: current,
                                patch: {
                                  tags: active
                                    ? current.tags.filter((t) => t !== tag)
                                    : [...current.tags, tag],
                                },
                              })
                            }
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </Space>
                    {(current.tags ?? []).includes("thông tin cá nhân") && (
                      <Alert
                        style={{ marginTop: 8 }}
                        type="info"
                        showIcon
                        message="Đoạn này sẽ tự động bị loại khi export STT mặc định."
                      />
                    )}
                  </div>

                  <div>
                    <label htmlFor="seg-note-input" style={{ fontSize: 12, fontWeight: 600 }}>
                      Ghi chú
                    </label>
                    <Input.TextArea
                      id="seg-note-input"
                      rows={2}
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      onBlur={() => {
                        if (draftNote !== (current.note ?? "")) {
                          patchSegmentMutation.mutate({
                            seg: current,
                            patch: { note: draftNote },
                            successMsg: "Đã lưu ghi chú đoạn.",
                          });
                        }
                      }}
                      placeholder="Ví dụ: nói nhỏ, có tiếng xe ngoài"
                      style={{ marginTop: 4 }}
                    />
                  </div>

                  <div
                    style={{
                      padding: "8px 10px",
                      background: "#F8FAFC",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--color-border)",
                      fontSize: 12,
                    }}
                  >
                    <div className="mono" style={{ color: "var(--color-text-muted)", marginBottom: 6 }}>
                      #{getSegNumber(current, currentIdx)} · {formatClock(current.start_ms / 1000)}–{formatClock(current.end_ms / 1000)} · v{current.version}
                      {typeof current.audio_metrics?.snr_db === "number" && (
                        <>
                          <br />
                          SNR: {current.audio_metrics.snr_db.toFixed(1)} dB
                          {typeof current.audio_metrics?.peak_dbfs === "number"
                            ? ` · Peak: ${current.audio_metrics.peak_dbfs.toFixed(1)} dBFS`
                            : ""}
                        </>
                      )}
                      {current.model_version && (
                        <>
                          <br />
                          {current.model_version}
                        </>
                      )}
                    </div>
                    {current.text_spoken && (
                      <details className="disclosure-box" style={{ marginBottom: 8 }}>
                        <summary style={{ fontSize: 12 }}>Dạng đọc chuẩn hóa</summary>
                        <div className="disclosure-body" style={{ fontSize: 12 }}>
                          {current.text_spoken}
                        </div>
                      </details>
                    )}
                    <Link to="/guide#rules" style={{ fontWeight: 600 }}>
                      Quy tắc Đúng/Sai →
                    </Link>
                  </div>
                </Space>
              </Card>
            )}
          </Col>
        </Row>
      )}
    </Space>
  );
}
