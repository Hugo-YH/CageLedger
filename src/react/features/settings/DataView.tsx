import { SettingsPanel as Card } from "./components/SettingsPanel";
import { List, Button as MobileButton } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { InboxOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Space, Statistic, Typography, Upload } from "antd";
import type { UploadProps } from "antd";
import { useRef, useState } from "react";

import { uploadFile, useIacucStatus } from "../../api/administration";
import type { SessionUser } from "../../api/contracts";
import { queryKeys } from "../../api/queryKeys";
import { formatDateTime, PageSkeleton, PageState, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { HelpPopover } from "../../components/ui/HelpPopover";
import { useLatestRequest } from "../../hooks/useLatestRequest";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";

type ImportKind = "iacuc" | "monthly" | "arrears";

export function DataView({ user }: { user: SessionUser }) {
  const mobile = useIsMobileLayout();
  const status = useIacucStatus();
  const { importError, uploading, upload } = useDataImport();
  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <WorkspaceToolbar ariaLabel="IACUC 项目信息" title="IACUC 项目信息" />
      <div className="workspace-body settings-workspace-body">
        {importError ? <Alert role="alert" showIcon title={importError} type="error" /> : null}
        <Card
          size="small"
          title={
            <Space size={4}>
              IACUC 索引
              <HelpPopover label="IACUC 索引说明">索引用于自动匹配项目名称、负责人、实验负责人和支撑经费。</HelpPopover>
            </Space>
          }
        >
          <div className="settings-import-grid">
            {status.isPending ? (
              <PageSkeleton compact label="索引状态" rows={3} variant="detail" />
            ) : status.isError ? (
              <PageState title="索引状态加载失败" retry={() => status.refetch()} />
            ) : mobile ? (
              <List className="mobile-settings-status">
                <List.Item
                  title="已索引记录"
                  description={
                    status.data?.updatedAt ? `最后更新 ${formatDateTime(status.data.updatedAt)}` : "尚未上传索引"
                  }
                >
                  {status.data?.count || 0} 条
                </List.Item>
              </List>
            ) : (
              <Space orientation="vertical" size={8}>
                <Statistic title="已索引记录" value={status.data?.count || 0} suffix="条" />
                <Typography.Text type="secondary">
                  {status.data?.updatedAt ? `最后更新 ${formatDateTime(status.data.updatedAt)}` : "尚未上传索引"}
                </Typography.Text>
              </Space>
            )}
            {user.role === "admin" ? (
              <ImportDragger
                accept=".csv,text/csv"
                label="上传 IACUC CSV"
                pendingFile={uploading?.name}
                disabled={Boolean(uploading)}
                onFile={(file) => void upload("iacuc", file)}
              />
            ) : null}
          </div>
        </Card>
      </div>
    </section>
  );
}

export function HistoricalLedgerImportView() {
  const { importError, uploading, upload } = useDataImport();
  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <WorkspaceToolbar ariaLabel="历史台账导入" title="历史台账导入" />
      <div className="workspace-body settings-workspace-body">
        {importError ? <Alert role="alert" showIcon title={importError} type="error" /> : null}
        <Card size="small" title="报销台账文件">
          <div className="settings-import-grid">
            <ImportDragger
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              label="导入月汇总 Excel"
              pendingFile={uploading?.kind === "monthly" ? uploading.name : undefined}
              disabled={Boolean(uploading)}
              onFile={(file) => void upload("monthly", file)}
            />
            <ImportDragger
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              label="导入欠缴汇算 Excel"
              pendingFile={uploading?.kind === "arrears" ? uploading.name : undefined}
              disabled={Boolean(uploading)}
              onFile={(file) => void upload("arrears", file)}
            />
          </div>
        </Card>
      </div>
    </section>
  );
}

function useDataImport() {
  const feedback = useOperationFeedback();
  const queryClient = useQueryClient();
  const [importError, setImportError] = useState("");
  const [uploading, setUploading] = useState<{ kind: ImportKind; name: string }>();
  useUnsavedChanges(false, Boolean(uploading));
  const uploadBusy = useRef(false);
  const uploadRequest = useLatestRequest();

  async function upload(kind: ImportKind, file?: File) {
    if (!file || uploadBusy.current) return;
    uploadBusy.current = true;
    const isCurrent = uploadRequest.begin();
    setUploading({ kind, name: file.name });
    setImportError("");
    try {
      const endpoint = kind === "iacuc" ? "/api/iacuc-index/upload" : `/api/reimbursement-records/import-${kind}`;
      const result = await uploadFile<{ count?: number }>(endpoint, file);
      if (kind === "iacuc") {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["iacuc-index"] }),
          queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.quantitySheetsRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot }),
          queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
          queryClient.invalidateQueries({ queryKey: ["filter-options", "quantity-sheets"] }),
          queryClient.invalidateQueries({ queryKey: ["filter-options", "settlement-candidates"] }),
          queryClient.invalidateQueries({ queryKey: queryKeys.principalIdentities }),
        ]);
      } else await queryClient.invalidateQueries({ queryKey: queryKeys.reimbursementRoot });
      if (isCurrent()) feedback.success("文件导入已完成", `${file.name}，共 ${result.count ?? 0} 条记录。`);
    } catch (error) {
      if (isCurrent()) setImportError(error instanceof Error ? error.message : "文件处理失败");
    } finally {
      uploadBusy.current = false;
      if (isCurrent()) setUploading(undefined);
    }
  }

  return { importError, uploading, upload };
}

function ImportDragger({
  accept,
  label,
  pendingFile,
  disabled,
  onFile,
}: {
  accept: string;
  label: string;
  pendingFile?: string;
  disabled: boolean;
  onFile: (file?: File) => void;
}) {
  const mobile = useIsMobileLayout();
  const pending = pendingFile !== undefined;
  const props: UploadProps = {
    accept,
    disabled,
    maxCount: 1,
    showUploadList: false,
    beforeUpload: (file) => {
      onFile(file);
      return Upload.LIST_IGNORE;
    },
  };
  if (mobile)
    return (
      <Upload {...props} className="mobile-settings-import">
        <MobileButton
          block
          color="primary"
          fill="outline"
          disabled={disabled}
          loading={pending}
          loadingText="正在处理文件"
          aria-label={label}
        >
          <InboxOutlined aria-hidden /> {label}
        </MobileButton>
      </Upload>
    );
  return (
    <Upload.Dragger {...props} aria-label={label} className="data-import-dragger">
      <p className="ant-upload-drag-icon">
        <InboxOutlined aria-hidden />
      </p>
      <p className="ant-upload-text">{label}</p>
      <p className="ant-upload-hint" aria-live="polite">
        {pending ? `正在处理文件… ${pendingFile}` : `点击选择或拖入 ${accept.split(",")[0]} 文件，选择后立即导入`}
      </p>
    </Upload.Dragger>
  );
}
