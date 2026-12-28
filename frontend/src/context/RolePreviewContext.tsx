import { useQueryClient } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  ACTIVE_PROJECT_KEY,
  apiFetch,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  setTokens,
  setUnauthorizedListener,
} from "../api/client";
import type { components } from "../api/schema";

export type AppRole = "super_admin" | "admin" | "reviewer" | "annotator";
export type NotifyType = "success" | "info" | "warning" | "error";
export type MeResponse = components["schemas"]["MeResponse"];
export type TokenResponse = components["schemas"]["TokenResponse"];

interface AuthContextValue {
  user: MeResponse | null;
  loading: boolean;
  activeProjectId: string;
  setActiveProjectId: (projectId: string) => void;
  role: AppRole;
  isAnyAdmin: boolean;
  login: (email: string, password: string) => Promise<MeResponse>;
  logout: () => void;
  refreshMe: () => Promise<MeResponse | null>;
  announce: (msg: string) => void;
  notify: (type: NotifyType, msg: string) => void;
  liveMessage: string;
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const ROLE_LABELS: Record<AppRole, string> = {
  super_admin: "Super admin",
  admin: "Admin project",
  reviewer: "Reviewer",
  annotator: "Annotator",
};

function pickDefaultProjectId(me: MeResponse): string {
  const accessible = new Set(me.projects.map((p) => p.id));
  try {
    const saved = localStorage.getItem(ACTIVE_PROJECT_KEY);
    if (saved && (me.is_super_admin || accessible.has(saved))) {
      return saved;
    }
  } catch {
    // Ignore storage read errors.
  }
  if (accessible.has("proj_01")) return "proj_01";
  return me.projects[0]?.id ?? "proj_01";
}

export function RolePreviewProvider({ children }: { children: ReactNode }) {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();

  const [user, setUser] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeProjectId, setActiveProjectIdState] = useState<string>("proj_01");
  const [liveMessage, setLiveMessage] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);

  const announce = useCallback((msg: string) => {
    setLiveMessage("");
    requestAnimationFrame(() => setLiveMessage(msg));
  }, []);

  const notify = useCallback(
    (type: NotifyType, msg: string) => {
      announce(msg);
      message.open({ type, content: msg, duration: 2.8 });
    },
    [announce, message],
  );

  const setActiveProjectId = useCallback(
    (projectId: string) => {
      setActiveProjectIdState(projectId);
      try {
        localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
      } catch {
        // Ignore.
      }
      queryClient.invalidateQueries({ queryKey: ["project-audio"] });
      queryClient.invalidateQueries({ queryKey: ["project-stats"] });
    },
    [queryClient],
  );

  const logout = useCallback(() => {
    clearTokens();
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const refreshMe = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const me = await apiFetch<MeResponse>("/auth/me");
      setUser(me);
      setActiveProjectIdState((prev) => {
        const accessible = new Set(me.projects.map((p) => p.id));
        if (prev && accessible.has(prev)) return prev;
        return pickDefaultProjectId(me);
      });
      return me;
    } catch {
      clearTokens();
      setUser(null);
      return null;
    }
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<MeResponse> => {
      const res = await apiFetch<TokenResponse>("/auth/login", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setTokens(res.access_token, res.refresh_token);
      queryClient.clear();
      setUser(res.user);
      const nextProj = pickDefaultProjectId(res.user);
      setActiveProjectIdState(nextProj);
      try {
        localStorage.setItem(ACTIVE_PROJECT_KEY, nextProj);
      } catch {
        // Ignore.
      }
      return res.user;
    },
    [queryClient],
  );

  useEffect(() => {
    setUnauthorizedListener(() => {
      setUser(null);
      queryClient.clear();
    });
    return () => setUnauthorizedListener(null);
  }, [queryClient]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      const hasToken = Boolean(getAccessToken() || getRefreshToken());
      if (!hasToken) {
        if (!cancelled) setLoading(false);
        return;
      }
      try {
        const me = await apiFetch<MeResponse>("/auth/me");
        if (!cancelled) {
          setUser(me);
          setActiveProjectIdState(pickDefaultProjectId(me));
        }
      } catch {
        clearTokens();
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const role: AppRole = useMemo(() => {
    if (!user) return "annotator";
    if (user.is_super_admin) return "super_admin";
    const projRole = user.project_roles?.[activeProjectId];
    if (projRole === "admin" || projRole === "reviewer" || projRole === "annotator") {
      return projRole;
    }
    const fallback = user.projects?.[0]?.role;
    if (fallback === "admin" || fallback === "reviewer" || fallback === "annotator") {
      return fallback;
    }
    return "annotator";
  }, [user, activeProjectId]);

  const isAnyAdmin = useMemo(() => {
    if (!user) return false;
    if (user.is_super_admin) return true;
    return Object.values(user.project_roles ?? {}).includes("admin");
  }, [user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      activeProjectId,
      setActiveProjectId,
      role,
      isAnyAdmin,
      login,
      logout,
      refreshMe,
      announce,
      notify,
      liveMessage,
      helpOpen,
      setHelpOpen,
    }),
    [
      user,
      loading,
      activeProjectId,
      setActiveProjectId,
      role,
      isAnyAdmin,
      login,
      logout,
      refreshMe,
      announce,
      notify,
      liveMessage,
      helpOpen,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside RolePreviewProvider");
  return ctx;
}

export const useRolePreview = useAuth;
