import { Button, Result, Spin } from "antd";
import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { RolePreviewProvider, useAuth, type AppRole } from "./context/RolePreviewContext";
import { AppLayout } from "./layouts/AppLayout";

const LoginPage = lazy(() => import("./pages/LoginPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const EditorPage = lazy(() => import("./pages/EditorPage"));
const ReviewPage = lazy(() => import("./pages/ReviewPage"));
const ProjectsPage = lazy(() => import("./pages/ProjectsPage"));
const FilesAndAssignPage = lazy(() => import("./pages/FilesAndAssignPage"));
const QueuePage = lazy(() => import("./pages/QueuePage"));
const ExportPage = lazy(() => import("./pages/ExportPage"));
const AdminConsolePage = lazy(() => import("./pages/AdminConsolePage"));
const AccountsPage = lazy(() => import("./pages/AccountsPage"));
const TtsPlaceholderPage = lazy(() => import("./pages/TtsPlaceholderPage"));
const GuidePage = lazy(() => import("./pages/GuidePage"));

function PageFallback() {
  return (
    <div style={{ display: "grid", placeItems: "center", minHeight: 240 }}>
      <Spin tip="Đang tải màn hình..." />
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div style={{ display: "grid", placeItems: "center", minHeight: "100vh" }}>
        <Spin size="large" tip="Đang xác thực phiên đăng nhập..." />
      </div>
    );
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
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/*"
              element={
                <RequireAuth>
                  <AppLayout>
                    <Suspense fallback={<PageFallback />}>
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
                    </Suspense>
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
