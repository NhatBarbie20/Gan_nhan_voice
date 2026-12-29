import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import {
  notifyRouteSuspenseEnd,
  notifyRouteSuspenseStart,
} from "./RouteProgressBar";

export type SkeletonVariant = "table" | "dashboard" | "editor";

interface PageSkeletonProps {
  variant?: SkeletonVariant;
  compact?: boolean;
  trackSuspense?: boolean;
}

function inferVariant(pathname: string): SkeletonVariant {
  if (pathname === "/") return "dashboard";
  if (pathname.startsWith("/editor")) return "editor";
  return "table";
}

/**
 * Layout-matched shimmer skeleton placeholder used for lazy route Suspense
 * and inline loading states (reserves space to prevent layout shifts).
 */
export function PageSkeleton({
  variant,
  compact = false,
  trackSuspense = true,
}: PageSkeletonProps) {
  const { pathname } = useLocation();
  const mode = variant ?? inferVariant(pathname);

  useEffect(() => {
    if (!trackSuspense) return undefined;
    notifyRouteSuspenseStart();
    return () => {
      notifyRouteSuspenseEnd();
    };
  }, [trackSuspense]);

  if (mode === "dashboard") {
    return (
      <div
        className="sk-container"
        role="status"
        aria-busy="true"
        aria-label="Đang tải tổng quan..."
      >
        <div className="sk-row-between">
          <div className="sk-block" style={{ width: 190, height: 22 }} />
          <div className="sk-block" style={{ width: 96, height: 32 }} />
        </div>
        <div className="sk-kpi-grid">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="sk-card">
              <div className="sk-block" style={{ width: "52%", height: 14 }} />
              <div className="sk-block" style={{ width: "38%", height: 28, marginTop: 10 }} />
              <div className="sk-block" style={{ width: "68%", height: 12, marginTop: 8 }} />
            </div>
          ))}
        </div>
        <div className="sk-card">
          <div className="sk-block" style={{ width: 160, height: 15, marginBottom: 12 }} />
          <div className="sk-pipeline-grid">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="sk-block" style={{ height: 54, borderRadius: 6 }} />
            ))}
          </div>
        </div>
        <div className="sk-split-grid">
          <div className="sk-card" style={{ minHeight: 190 }}>
            <div className="sk-block" style={{ width: "42%", height: 15, marginBottom: 14 }} />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="sk-block" style={{ width: "100%", height: 20, marginTop: 10 }} />
            ))}
          </div>
          <div className="sk-card" style={{ minHeight: 190 }}>
            <div className="sk-block" style={{ width: "48%", height: 15, marginBottom: 14 }} />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="sk-block" style={{ width: "100%", height: 20, marginTop: 10 }} />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (mode === "editor") {
    return (
      <div
        className="sk-container"
        role="status"
        aria-busy="true"
        aria-label="Đang tải trình gán nhãn..."
      >
        {!compact && (
          <>
            <div className="sk-card" style={{ padding: "10px 14px" }}>
              <div className="sk-row-between">
                <div className="sk-inline">
                  <div className="sk-block" style={{ width: 220, height: 32 }} />
                  <div className="sk-block" style={{ width: 130, height: 14 }} />
                </div>
                <div className="sk-inline">
                  <div className="sk-block" style={{ width: 82, height: 32 }} />
                  <div className="sk-block" style={{ width: 112, height: 32 }} />
                </div>
              </div>
            </div>
            <div className="sk-card" style={{ padding: 12 }}>
              <div className="sk-block" style={{ width: "100%", height: 68, borderRadius: 6 }} />
            </div>
          </>
        )}
        <div className="sk-editor-grid">
          <div className="sk-card">
            <div className="sk-block" style={{ width: "60%", height: 16, marginBottom: 12 }} />
            <div className="sk-block" style={{ width: "100%", height: 28, marginBottom: 10 }} />
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="sk-block" style={{ width: "100%", height: 52, marginTop: 8 }} />
            ))}
          </div>
          <div className="sk-card">
            <div className="sk-block" style={{ width: "75%", height: 32, marginBottom: 14 }} />
            <div className="sk-block" style={{ width: "100%", height: 56, marginBottom: 14 }} />
            <div className="sk-block" style={{ width: "100%", height: 96, marginBottom: 14 }} />
            <div className="sk-inline">
              <div className="sk-block" style={{ width: 150, height: 36 }} />
              <div className="sk-block" style={{ width: 160, height: 36 }} />
            </div>
          </div>
          <div className="sk-card">
            <div className="sk-block" style={{ width: "65%", height: 14, marginBottom: 10 }} />
            <div className="sk-block" style={{ width: "100%", height: 32, marginBottom: 16 }} />
            <div className="sk-block" style={{ width: "45%", height: 14, marginBottom: 10 }} />
            <div className="sk-inline" style={{ flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="sk-block" style={{ width: 78, height: 26, borderRadius: 999 }} />
              ))}
            </div>
            <div className="sk-block" style={{ width: "100%", height: 72 }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="sk-container"
      role="status"
      aria-busy="true"
      aria-label="Đang tải màn hình..."
    >
      <div className="sk-row-between">
        <div className="sk-inline">
          <div className="sk-block" style={{ width: 92, height: 24, borderRadius: 999 }} />
          <div className="sk-block" style={{ width: 118, height: 24, borderRadius: 999 }} />
          <div className="sk-block" style={{ width: 110, height: 24, borderRadius: 999 }} />
        </div>
        <div className="sk-inline">
          <div className="sk-block" style={{ width: 88, height: 32 }} />
          <div className="sk-block" style={{ width: 122, height: 32 }} />
        </div>
      </div>
      <div className="sk-card">
        <div className="sk-inline" style={{ flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
          <div className="sk-block" style={{ width: 240, height: 32 }} />
          <div className="sk-block" style={{ width: 160, height: 32 }} />
          <div className="sk-block" style={{ width: 140, height: 32 }} />
        </div>
        <div className="sk-block" style={{ width: "100%", height: 34, marginBottom: 8, borderRadius: 4 }} />
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="sk-table-row">
            <div className="sk-block" style={{ width: "22%", height: 18 }} />
            <div className="sk-block" style={{ width: "30%", height: 18 }} />
            <div className="sk-block" style={{ width: "28%", height: 18 }} />
            <div className="sk-block" style={{ width: "12%", height: 24 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
