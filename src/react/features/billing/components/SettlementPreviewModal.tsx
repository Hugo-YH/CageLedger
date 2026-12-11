import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../../domain/personNames";
import { PlayCircleOutlined } from "@ant-design/icons";
import { Alert, Button, Tag, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { useMemo, useState } from "react";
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

export function SettlementPreviewModal({
  selected,
  result,
  loading = false,
  error = "",
  onRetry,
  generatePending,
  pdfExporting,
  hasWorkflow,
  workflowStatus,
  revertPending,
  canWithdraw,
  onClose,
  afterClose,
  onExportPdf,
  onRevert,
  onStartSettlement,
}: {
  selected: SettlementCandidate;
  result: BillingStatementResponse | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  generatePending: boolean;
  pdfExporting: boolean;
  hasWorkflow: boolean;
  workflowStatus?: string;
  revertPending: boolean;
  canWithdraw: boolean;
  onClose: () => void;
  afterClose?: () => void;
  onExportPdf: () => void;
  onRevert: (note: string) => Promise<void>;
  onStartSettlement: () => void;
}) {
  const feedback = useOperationFeedback();
  const previewMarkup = useMemo(() => (result ? settlementStatementHtml(result, false) : ""), [result]);
  const canInitiate = !hasWorkflow || workflowStatus === "statement_generated";
  const unavailable = loading || Boolean(error) || !result;
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const displayedStatus =
    workflowStatus === "statement_archived" || workflowStatus === "statement_locked"
      ? workflowStatus
      : "statement_sent";
  return (
    <Modal
      open
      rootClassName="app-modal-root settlement-preview-modal"
      title={
        <BillingPreviewTitle
          title={`${formatPersonNames(selected.pi)} · ${selected.month} · ${selected.feeType === "technical_service" ? "技术服务费" : "饲养费"}`}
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
              <Button
                icon={<ActionIcon name="download" />}
                disabled={unavailable}
                loading={pdfExporting}
                aria-busy={pdfExporting}
                onClick={onExportPdf}
              >
                导出 PDF
              </Button>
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
