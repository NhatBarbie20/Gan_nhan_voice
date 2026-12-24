import { DownloadOutlined, ReloadOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  Row,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";

import { apiFetch } from "../api/client";
import type { components } from "../api/schema";
import { useRolePreview } from "../context/RolePreviewContext";

type ProjectStatsResponse = components["schemas"]["ProjectStatsResponse"];
type ExportJobResponse = components["schemas"]["ExportJobResponse"];

const PROJECT_ID = "proj_01";

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "0s";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}p ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}g ${m % 60}p`;
}

export default function ExportPage() {
  const { notify } = useRolePreview();
  const queryClient = useQueryClient();

  const statsQuery = useQuery<ProjectStatsResponse>({
    queryKey: ["project-stats", PROJECT_ID],
    queryFn: () => apiFetch<ProjectStatsResponse>(`/projects/${PROJECT_ID}/stats`),
    retry: 1,
  });

  const exportsQuery = useQuery<ExportJobResponse[]>({
    queryKey: ["exports", PROJECT_ID],
    queryFn: () => apiFetch<ExportJobResponse[]>(`/exports?project_id=${PROJECT_ID}`),
    retry: 1,
  });

  const createExportMutation = useMutation({
    mutationFn: () =>
      apiFetch<ExportJobResponse>("/exports", {
        method: "POST",
        body: JSON.stringify({
          project_id: PROJECT_ID,
          format: "master",
        }),
      }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ["exports", PROJECT_ID] });
      const totals = (created.manifest?.totals ?? {}) as { segments?: number; files?: number };
      notify(
        "success",
        `Đã tạo gói dataset chuẩn (${totals.segments ?? 0} đoạn từ ${totals.files ?? 0} file).`,
      );
    },
    onError: (err: Error) => notify("error", `Lỗi tạo export: ${err.message}`),
  });

  const stats = statsQuery.data;

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>QA &amp; Export Dataset</h1>
          <Typography.Text type="secondary">
            Xuất 1 gói chuẩn duy nhất dùng chung cho ASR, TTS, Diarization và LLM (project {PROJECT_ID})
          </Typography.Text>
        </div>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            statsQuery.refetch();
            exportsQuery.refetch();
          }}
        >
          Làm mới
        </Button>
      </div>

      {statsQuery.isError && (
        <Alert type="error" showIcon message={(statsQuery.error as Error).message} />
      )}

      <Card size="small" title="Xuất Dataset chuẩn" style={{ borderColor: "var(--color-border)" }}>
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          <Row gutter={[12, 12]}>
            <Col xs={12} sm={6}>
              <Card size="small" style={{ background: "#F8FAFC", borderColor: "var(--color-border)" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Tổng file
                </Typography.Text>
                <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                  {stats?.files.total ?? 0}
                </div>
              </Card>
            </Col>
            <Col xs={12} sm={6}>
              <Card size="small" style={{ background: "#F8FAFC", borderColor: "var(--color-border)" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Đoạn sẵn sàng xuất
                </Typography.Text>
                <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                  {stats?.segments.labeled_count ?? 0}
                </div>
              </Card>
            </Col>
            <Col xs={12} sm={6}>
              <Card size="small" style={{ background: "#F8FAFC", borderColor: "var(--color-border)" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Tổng thời lượng
                </Typography.Text>
                <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                  {formatDuration(stats?.files.total_duration_s ?? 0)}
                </div>
              </Card>
            </Col>
            <Col xs={12} sm={6}>
              <Card size="small" style={{ background: "#F8FAFC", borderColor: "var(--color-border)" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Số speaker
                </Typography.Text>
                <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>
                  {stats?.speakers_count ?? 0}
                </div>
              </Card>
            </Col>
          </Row>

          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            Gói ZIP gồm{" "}
            <code className="mono">dataset.csv</code>,{" "}
            <code className="mono">dataset.jsonl</code>,{" "}
            <code className="mono">diarization.rttm</code>,{" "}
            <code className="mono">evaluation.uem</code> và{" "}
            <code className="mono">manifest.json</code>. Tự động xuất toàn bộ đoạn đã chấm &amp; đã nộp,
            loại PII (&ldquo;thông tin cá nhân&rdquo;), chỉ lưu{" "}
            <code className="mono">start/end</code> (không nhân đôi file WAV, không chia split).
          </Typography.Text>

          <div>
            <Button
              type="primary"
              size="large"
              icon={<DownloadOutlined />}
              loading={createExportMutation.isPending}
              onClick={() => createExportMutation.mutate()}
            >
              Xuất Dataset chuẩn (ZIP)
            </Button>
          </div>
        </Space>
      </Card>

      <Card
        size="small"
        title={`Lịch sử snapshot đã xuất (${exportsQuery.data?.length ?? 0})`}
        style={{ borderColor: "var(--color-border)" }}
      >
        <Table
          size="small"
          loading={exportsQuery.isLoading}
          rowKey="id"
          pagination={{ pageSize: 8 }}
          dataSource={exportsQuery.data ?? []}
          locale={{ emptyText: "Chưa có snapshot nào. Bấm 'Xuất Dataset chuẩn (ZIP)' ở trên để tạo." }}
          columns={[
            {
              title: "ID",
              dataIndex: "id",
              key: "id",
              render: (v: string) => <span className="mono">{v.slice(0, 10)}</span>,
            },
            {
              title: "Định dạng",
              dataIndex: "format",
              key: "format",
              render: (f: string) => (
                <Tag color={f === "master" ? "cyan" : "default"}>
                  {f === "master" ? "Dataset chuẩn (master)" : f}
                </Tag>
              ),
            },
            {
              title: "Quy mô",
              key: "totals",
              render: (_, row) => {
                const t = (row.manifest?.totals ?? {}) as {
                  files?: number;
                  segments?: number;
                  duration_s?: number;
                };
                return (
                  <span className="mono" style={{ fontSize: 12 }}>
                    {t.segments ?? 0} đoạn / {t.files ?? 0} file ({(t.duration_s ?? 0).toFixed(1)}s)
                  </span>
                );
              },
            },
            {
              title: "Tạo lúc",
              dataIndex: "created_at",
              key: "created_at",
              render: (v?: string | null) => (v ? new Date(v).toLocaleString("vi-VN") : "—"),
            },
            {
              title: "Tải về",
              key: "actions",
              align: "right",
              render: (_, row) => (
                <Button
                  size="small"
                  type="primary"
                  icon={<DownloadOutlined />}
                  href={row.download_url}
                  target="_blank"
                >
                  Tải ZIP
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
