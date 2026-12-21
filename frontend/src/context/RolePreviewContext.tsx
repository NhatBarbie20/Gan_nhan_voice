import { App as AntdApp } from "antd";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

export type AppRole = "super_admin" | "admin" | "reviewer" | "annotator";
export type NotifyType = "success" | "info" | "warning" | "error";

interface RolePreviewContextValue {
  role: AppRole;
  setRole: (role: AppRole) => void;
  announce: (msg: string) => void;
  notify: (type: NotifyType, msg: string) => void;
  liveMessage: string;
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
}

const RolePreviewContext = createContext<RolePreviewContextValue | null>(null);

export const ROLE_LABELS: Record<AppRole, string> = {
  super_admin: "Super admin",
  admin: "Admin project",
  reviewer: "Reviewer",
  annotator: "Annotator",
};

export function RolePreviewProvider({ children }: { children: ReactNode }) {
  const { message } = AntdApp.useApp();
  const [role, setRole] = useState<AppRole>("admin");
  const [liveMessage, setLiveMessage] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);

  const announce = useCallback((msg: string) => {
    setLiveMessage("");
    requestAnimationFrame(() => setLiveMessage(msg));
  }, []);

  const notify = useCallback(
    (type: NotifyType, msg: string) => {
      announce(msg);
      message.open({ type, content: msg, duration: 2.6 });
    },
    [announce, message],
  );

  return (
    <RolePreviewContext.Provider
      value={{ role, setRole, announce, notify, liveMessage, helpOpen, setHelpOpen }}
    >
      {children}
    </RolePreviewContext.Provider>
  );
}

export function useRolePreview() {
  const ctx = useContext(RolePreviewContext);
  if (!ctx) throw new Error("useRolePreview must be used inside RolePreviewProvider");
  return ctx;
}
