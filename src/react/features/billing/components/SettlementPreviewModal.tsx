import { MobileActionMenu } from "../../../components/ui/MobilePageActions";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../../domain/personNames";
import { DownOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Dropdown, Tag, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { useMemo, useRef, useState } from "react";
import { tagColors } from "../../../../theme/visual-system.mjs";

import type { BillingStatementResponse, SettlementCandidate } from "../../../api/contracts";
import { ActionIcon } from "../../../components/ui";
import { PageSkeleton } from "../../../components/WorkspaceUi";
import { openSettlementPrint, settlementStatementHtml } from "../../../print/settlement";
import { BatchWithdrawConfirmModal } from "./BatchWithdrawConfirmModal";
import { BillingPreviewTitle } from "./BillingPreviewTitle";

const workflowLabels = {
  statement_sent: "已发起结算流程",
  statement_archived: "已登记结算流程",
  statement_locked: "已归档结算流程",
};

export type SettlementDownloadKind = "pdf" | "paper" | "zip";

export function SettlementPreviewModal({
  selected,
  result,
  loading = false,
  error = "",
  onRetry,
  generatePending,
  downloadPending,
  hasWorkflow,
  workflowStatus,
  revertPending,
  canWithdraw,
  onClose,
  afterClose,
  onDownload,
  onRevert,
  onStartSettlement,
}: {
  selected: SettlementCandidate;
  result: BillingStatementResponse | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  generatePending: boolean;
  downloadPending: boolean;
  hasWorkflow: boolean;
  workflowStatus?: string;
  revertPending: boolean;
  canWithdraw: boolean;
  onClose: () => void;
  afterClose?: () => void;
  onDownload: (kind: SettlementDownloadKind) => void;
  onRevert: (note: string) => Promise<void>;
  onStartSettlement: () => void;
}) {
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const previewMarkup = useMemo(() => (result ? settlementStatementHtml(result, false) : ""), [result]);
  const canInitiate = !hasWorkflow || workflowStatus === "statement_generated";
  const unavailable = loading || Boolean(error) || !result;
  const technicalService = selected.feeType === "technical_service";
  const hasPaper = Boolean(result?.documentVersion && result.quantitySheetAttachments?.length);
  const noPaper = hasPaper ? undefined : "这份结算单关联的数量统计表未上传纸质附件";
  const downloads = [
    { key: "pdf", label: "饲养费核算汇总表（PDF）", icon: <ActionIcon name="document" /> },
    {
      key: "paper",
      label: "纸质数量统计表附件",
      icon: <ActionIcon name="download" />,
      disabled: !hasPaper,
      title: noPaper,
    },
    {
      key: "zip",
      label: "打包下载（ZIP）",
      icon: <ActionIcon name="download" />,
      disabled: !hasPaper,
      title: noPaper,
    },
  ] satisfies Array<{
    key: SettlementDownloadKind;
    label: string;
    icon: React.ReactElement;
    disabled?: boolean;
    title?: string;
  }>;
  const [downloadOpen, setDownloadOpen] = useState(false);
  const downloadTrigger = useRef<HTMLButtonElement>(null);
  const menuOpen = downloadOpen && !downloadPending && !unavailable;
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const displayedStatus =
    workflowStatus === "statement_archived" || workflowStatus === "statement_locked"
      ? workflowStatus
      : "statement_sent";
  return (
    <Modal
      open
      keyboard={!menuOpen}
      rootClassName="app-modal-root settlement-preview-modal"
      title={
        <BillingPreviewTitle
          title={`${formatPersonNames(selected.pi)} · ${selected.month} · ${technicalService ? "技术服务费" : "饲养费"}`}
          actionLabel="结算单预览操作"
          status={
            canInitiate ? null : (
              <Tag color={tagColors.workflow[displayedStatus]}>{workflowLabels[displayedStatus]}</Tag>
            )
          }
          context={
            selected.iacucs.length ? (
              <Typography.Text className="settlement-preview-iacucs" type="secondary">
                <strong>伦理号</strong> {selected.iacucs.join("、")}
              </Typography.Text>
            ) : null
          }
          actions={
            <>
              <Button
                icon={<ActionIcon name="print" />}
                disabled={unavailable}
                onClick={() => {
                  if (!result || unavailable) return;
                  if (openSettlementPrint(result, previewMarkup))
                    feedback.info("已打开打印窗口", "请在打印窗口中完成打印。");
                  else feedback.error("未能打开打印窗口", "请允许浏览器弹出窗口后重试。");
                }}
              >
                打印结算单
              </Button>
              {technicalService ? (
                <Button
                  icon={<ActionIcon name="download" />}
                  disabled={unavailable}
                  loading={downloadPending}
                  aria-busy={downloadPending}
                  onClick={() => onDownload("pdf")}
                >
                  导出 PDF
                </Button>
              ) : mobile ? (
                <MobileActionMenu
                  label="下载结算资料"
                  buttonLabel="下载结算资料"
                  icon={<ActionIcon name="download" />}
                  disabled={unavailable || downloadPending}
                  loading={downloadPending}
                  context={noPaper}
                  actions={downloads.map((action) => ({ ...action, onClick: () => onDownload(action.key) }))}
                />
              ) : (
                <Dropdown
                  disabled={unavailable || downloadPending}
                  getPopupContainer={(trigger) => trigger.closest<HTMLElement>(".ant-modal-container") ?? document.body}
                  menu={{
                    items: downloads,
                    onClick: ({ key }) => {
                      setDownloadOpen(false);
                      downloadTrigger.current?.focus();
                      onDownload(key as SettlementDownloadKind);
                    },
                  }}
                  onOpenChange={setDownloadOpen}
                  open={menuOpen}
                  placement="bottomRight"
                  trigger={["click"]}
                >
                  <Button
                    ref={downloadTrigger}
                    aria-busy={downloadPending}
                    aria-expanded={menuOpen}
                    aria-haspopup="menu"
                    disabled={unavailable}
                    icon={<ActionIcon name="download" />}
                    loading={downloadPending}
                  >
                    下载结算资料 <DownOutlined aria-hidden />
                  </Button>
                </Dropdown>
              )}
              {canWithdraw && hasWorkflow && workflowStatus === "statement_sent" ? (
                <Button
                  danger
                  icon={<ActionIcon name="undo" />}
                  loading={revertPending}
                  aria-busy={revertPending}
                  disabled={unavailable}
                  onClick={() => setWithdrawOpen(true)}
                >
                  撤回
                </Button>
              ) : null}
              {canInitiate ? (
                <Button
                  icon={<PlayCircleOutlined aria-hidden />}
                  loading={generatePending}
                  aria-busy={generatePending}
                  type="primary"
                  disabled={unavailable}
                  onClick={onStartSettlement}
                >
                  发起结算流程
                </Button>
              ) : null}
            </>
          }
        />
      }
      width={1200}
      footer={null}
      onCancel={onClose}
      afterClose={afterClose}
    >
      {error ? (
        <Alert role="alert" showIcon type="error" title={error} action={<Button onClick={onRetry}>重试</Button>} />
      ) : null}
      {loading ? (
        <PageSkeleton embedded label="结算预览" variant="detail" rows={4} />
      ) : result ? (
        <div className="settlement-preview settlement-document-preview">
          <iframe title="结算单预览" srcDoc={previewMarkup} />
        </div>
      ) : null}
      <BatchWithdrawConfirmModal
        count={1}
        open={withdrawOpen}
        pending={revertPending}
        title="撤回结算流程"
        onCancel={() => setWithdrawOpen(false)}
        onConfirm={onRevert}
      />
    </Modal>
  );
}
