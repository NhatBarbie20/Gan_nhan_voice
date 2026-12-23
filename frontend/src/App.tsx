import { Spin } from "antd";
import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { RolePreviewProvider } from "./context/RolePreviewContext";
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
const TtsPlaceholderPage = lazy(() => import("./pages/TtsPlaceholderPage"));
const GuidePage = lazy(() => import("./pages/GuidePage"));

function PageFallback() {
  return (
    <div style={{ display: "grid", placeItems: "center", minHeight: 240 }}>
      <Spin tip="Đang tải màn hình..." />
    </div>
  );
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
                <AppLayout>
                  <Suspense fallback={<PageFallback />}>
                    <Routes>
                      <Route path="/" element={<DashboardPage />} />
                      <Route path="/queue" element={<QueuePage />} />
                      <Route path="/editor" element={<EditorPage />} />
                      <Route path="/editor/:audioId" element={<EditorPage />} />
                      <Route path="/review" element={<ReviewPage />} />
                      <Route path="/projects" element={<ProjectsPage />} />
                      <Route path="/files" element={<FilesAndAssignPage />} />
                      <Route path="/exports" element={<ExportPage />} />
                      <Route path="/tts" element={<TtsPlaceholderPage />} />
                      <Route path="/admin" element={<AdminConsolePage />} />
                      <Route path="/guide" element={<GuidePage />} />
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </Suspense>
                </AppLayout>
              }
            />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </RolePreviewProvider>
  );
}

export default App;
