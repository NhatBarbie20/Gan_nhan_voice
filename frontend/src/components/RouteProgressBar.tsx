import { useIsFetching } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

let suspenseCount = 0;
const listeners = new Set<() => void>();

function emitSuspense() {
  for (const listener of listeners) {
    listener();
  }
}

export function notifyRouteSuspenseStart(): void {
  suspenseCount += 1;
  emitSuspense();
}

export function notifyRouteSuspenseEnd(): void {
  suspenseCount = Math.max(0, suspenseCount - 1);
  emitSuspense();
}

function useRouteSuspenseActive(): boolean {
  const [active, setActive] = useState(suspenseCount > 0);
  useEffect(() => {
    const sync = () => setActive(suspenseCount > 0);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return active;
}

/**
 * Slim top progress bar pinned along the bottom edge of the sticky Header.
 * Activates instantly (0ms) for lazy route chunk loads and after a 120ms debounce
 * for background TanStack Query fetches to prevent flicker on cache hits.
 */
export function RouteProgressBar() {
  const isFetching = useIsFetching() > 0;
  const isRouteLoading = useRouteSuspenseActive();

  const [visible, setVisible] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  useEffect(() => {
    const active = isRouteLoading || isFetching;
    clearTimers();

    if (active) {
      setFinishing(false);
      if (isRouteLoading) {
        setVisible(true);
      } else if (!visible) {
        showTimerRef.current = window.setTimeout(() => {
          setVisible(true);
          showTimerRef.current = null;
        }, 120);
      }
      return clearTimers;
    }

    if (visible) {
      setFinishing(true);
      hideTimerRef.current = window.setTimeout(() => {
        setVisible(false);
        setFinishing(false);
        hideTimerRef.current = null;
      }, 240);
    }

    return clearTimers;
  }, [isRouteLoading, isFetching, visible]);

  if (!visible) return null;

  return (
    <div className="route-progress-track" aria-hidden="true">
      <div
        className={`route-progress-bar ${finishing ? "route-progress-bar--done" : "route-progress-bar--active"}`}
      />
    </div>
  );
}
