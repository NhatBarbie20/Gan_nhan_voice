import { Button, Result } from "antd";
import { Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { PageSkeleton } from "./components/PageSkeleton";
import { RolePreviewProvider, useAuth, type AppRole } from "./context/RolePreviewContext";
import { AppLayout } from "./layouts/AppLayout";
import { lazyPages } from "./routes/routeLoaders";

const {
  LoginPage,
  DashboardPage,
  EditorPage,
  ReviewPage,
  ProjectsPage,
  FilesAndAssignPage,
  QueuePage,
  ExportPage,
  AccountsPage,
  AdminConsolePage,
  TtsPlaceholderPage,
  GuidePage,
} = lazyPages;

function AuthSplash() {
  return (
    <div className="auth-splash" role="status" aria-busy="true" aria-label="Đang xác thực phiên đăng nhập...">
      <div className="auth-splash-card">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <img
            src="/thinklabel-logo-mark.png"
            alt=""
            width={28}
            height={28}
            style={{ display: "block", flexShrink: 0 }}
          />
          <span
            style={{
              fontFamily: "var(--font-heading)",
              fontSize: 18,
              fontWeight: 700,
              color: "#273869",
            }}
          >
            ThinkLabel Studio
          </span>
        </div>
        <div className="auth-splash-bar" aria-hidden="true" />
      </div>
    </div>
  );
}

function RouteTransitionShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const transitionKey = pathname.startsWith("/editor") ? "/editor" : pathname;
  return (
    <div key={transitionKey} className="page-transition">
      <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <AuthSplash />;
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <>{children}</>;
}

function RequireRole({ allowed, children }: { allowed: AppRole[]; children: ReactNode }) {
  const { role } = useAuth();
  const navigate = useNavigate();

  if (!allowed.includes(role)) {
    return (
      <Result
        status="403"
        title="403 — Không có quyền truy cập"
        subTitle="Vai trò hiện tại của bạn trong project này không được phép mở chức năng này."
        extra={
          <Button type="primary" onClick={() => navigate("/")}>
            Quay về Dashboard
          </Button>
        }
      />
    );
  }
  return <>{children}</>;
}

function RequireAnyAdmin({ children }: { children: ReactNode }) {
  const { isAnyAdmin } = useAuth();
  const navigate = useNavigate();

  if (!isAnyAdmin) {
    return (
      <Result
        status="403"
        title="403 — Không có quyền truy cập"
        subTitle="Chỉ Admin project hoặc Super admin mới có quyền quản lý tài khoản."
        extra={
          <Button type="primary" onClick={() => navigate("/")}>
            Quay về Dashboard
          </Button>
        }
      />
    );
  }
  return <>{children}</>;
}

export function App() {
  return (
    <RolePreviewProvider>
      <BrowserRouter>
        <Suspense fallback={<AuthSplash />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/*"
              element={
                <RequireAuth>
                  <AppLayout>
                    <RouteTransitionShell>
                      <Routes>
                        <Route path="/" element={<DashboardPage />} />
                        <Route path="/queue" element={<QueuePage />} />
                        <Route path="/editor" element={<EditorPage />} />
                        <Route path="/editor/:audioId" element={<EditorPage />} />
                        <Route
                          path="/review"
                          element={
                            <RequireRole allowed={["super_admin", "admin", "reviewer"]}>
                              <ReviewPage />
                            </RequireRole>
                          }
                        />
                        <Route
                          path="/projects"
                          element={
                            <RequireRole allowed={["super_admin", "admin"]}>
                              <ProjectsPage />
                            </RequireRole>
                          }
                        />
                        <Route
                          path="/files"
                          element={
                            <RequireRole allowed={["super_admin", "admin"]}>
                              <FilesAndAssignPage />
                            </RequireRole>
                          }
                        />
                        <Route
                          path="/exports"
                          element={
                            <RequireRole allowed={["super_admin", "admin"]}>
                              <ExportPage />
                            </RequireRole>
                          }
                        />
                        <Route
                          path="/tts"
                          element={
                            <RequireRole allowed={["super_admin", "admin", "reviewer"]}>
                              <TtsPlaceholderPage />
                            </RequireRole>
                          }
                        />
                        <Route
                          path="/accounts"
                          element={
                            <RequireAnyAdmin>
                              <AccountsPage />
                            </RequireAnyAdmin>
                          }
                        />
                        <Route
                          path="/admin"
                          element={
                            <RequireRole allowed={["super_admin", "admin"]}>
                              <AdminConsolePage />
                            </RequireRole>
                          }
                        />
                        <Route path="/guide" element={<GuidePage />} />
                        <Route path="*" element={<Navigate to="/" replace />} />
                      </Routes>
                    </RouteTransitionShell>
                  </AppLayout>
                </RequireAuth>
              }
            />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </RolePreviewProvider>
  );
}

export default App;
