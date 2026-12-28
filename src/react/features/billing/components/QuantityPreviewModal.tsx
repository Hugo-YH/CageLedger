import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { useId, useMemo, useState } from "react";
import { ApiError } from "../../../api/client";
import type { QuantitySheet } from "../../../api/contracts";
import { downloadQuantitySheetPaperAttachment } from "../../../api/quantitySheets";
import { ActionIcon } from "../../../components/ui";
import { PageSkeleton } from "../../../components/WorkspaceUi";
import { openQuantitySheetsPrint, quantitySheetPreviewMarkup } from "../../../print/quantitySheets";
import { usePdfExport } from "../hooks/usePdfExport";
import { BillingPreviewTitle } from "./BillingPreviewTitle";
import { PaperAttachmentDownloadButton } from "./PaperAttachmentDownloadButton";

export function QuantityPreviewModal({
  sheet,
  inferredCages,
  loading,
  error = "",
  onRetry,
  onClose,
}: {
  sheet?: QuantitySheet;
  inferredCages?: Record<string, number>;
  loading: boolean;
  error?: string;
  onRetry?: () => void;
  onClose: () => void;
}) {
  const feedback = useOperationFeedback();
  const pdfExport = usePdfExport();
  const [rejectedVersion, setRejectedVersion] = useState<{ id: string; updatedAt: string }>();
  const stale = sheet && rejectedVersion?.id === sheet.id && rejectedVersion.updatedAt === sheet.updatedAt;
  const unavailable = loading || Boolean(error) || Boolean(stale);
  const missingPaperAttachment = Boolean(sheet && !sheet.paperAttachment && !unavailable);
  const paperAttachmentHintId = useId();

  async function exportSheet() {
    if (!sheet || unavailable) return;
    try {
      await pdfExport.exportPdf({
        kind: "quantity_sheet",
        ids: [sheet.id],
        expectedVersions: { [sheet.id]: sheet.updatedAt },
      });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409)
        setRejectedVersion({ id: sheet.id, updatedAt: sheet.updatedAt });
    }
  }

  async function downloadPaperAttachment({ id, updatedAt }: QuantitySheet) {
    try {
      return await downloadQuantitySheetPaperAttachment(id, updatedAt);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) setRejectedVersion({ id, updatedAt });
      throw failure;
    }
  }

  return (
    <Modal
      className="quantity-react-preview"
      rootClassName="app-modal-root"
      footer={null}
      title={
        <BillingPreviewTitle
          title={sheet ? `${sheet.month} · ${sheet.iacuc}` : "预览数量统计表"}
          actionLabel="数量统计表预览操作"
          actions={
            <>
              <Button
                icon={<ActionIcon name="print" />}
                disabled={!sheet || unavailable}
                onClick={() => {
                  if (!sheet || unavailable) return;
                  if (openQuantitySheetsPrint([sheet])) feedback.info("已打开打印窗口", "请在打印窗口中完成打印。");
                  else feedback.error("未能打开打印窗口", "请允许浏览器弹出窗口后重试。");
                }}
              >
                打印
              </Button>
              <Button
                icon={<ActionIcon name="download" />}
                disabled={!sheet || unavailable}
                loading={pdfExport.isExporting}
                aria-busy={pdfExport.isExporting}
                onClick={() => void exportSheet()}
              >
                导出 PDF
              </Button>
              <PaperAttachmentDownloadButton
                icon={<ActionIcon name="download" />}
                disabled={unavailable}
                aria-describedby={missingPaperAttachment ? paperAttachmentHintId : undefined}
                download={sheet?.paperAttachment ? () => downloadPaperAttachment(sheet) : undefined}
              />
            </>
          }
        />
      }
      onCancel={onClose}
      open
      width="min(1120px, calc(100vw - 32px))"
    >
      {error ? (
        <Alert
          role="alert"
          showIcon
          type="error"
          title="数量统计表详情读取失败"
          description={error}
          action={<Button onClick={onRetry}>重试读取</Button>}
        />
      ) : null}
      {stale && !error ? (
        <Alert
          showIcon
          type="warning"
          title="数量统计表已更新"
          description="请重新读取并核对预览，再打印或下载。"
          action={<Button onClick={onRetry}>重新读取</Button>}
        />
      ) : null}
      {sheet?.lockedForSettlement && !error ? (
        <Alert type="info" showIcon title="该数量统计表已用于结算，不能编辑或删除。" />
      ) : null}
      {missingPaperAttachment ? (
        <Alert
          role="status"
          type="info"
          showIcon
          title={<span id={paperAttachmentHintId}>该数量统计表未上传纸质附件。</span>}
        />
      ) : null}
      {loading || (!sheet && !error) ? (
        <PageSkeleton compact label="数量统计表预览" rows={4} variant="detail" />
      ) : sheet ? (
        <QuantityPreview sheet={sheet} inferredCages={inferredCages} />
      ) : null}
    </Modal>
  );
}

function QuantityPreview({ sheet, inferredCages }: { sheet: QuantitySheet; inferredCages?: Record<string, number> }) {
  const { markup, hasInferredCages } = useMemo(
    () => quantitySheetPreviewMarkup(sheet, inferredCages),
    [sheet, inferredCages],
  );
  return (
    <>
      {hasInferredCages && (
        <Alert
          role="status"
          type="info"
          showIcon
          title="* 为按一只一笼补算的笼数，仅用于饲养运行数据。打印、PDF 和结算仍使用原表。"
        />
      )}
      <div className="quantity-stat-preview" dangerouslySetInnerHTML={{ __html: markup }} />
    </>
  );
}
