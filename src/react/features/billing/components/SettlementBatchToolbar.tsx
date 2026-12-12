import { useMemo, type ReactNode } from "react";
import { DownloadOutlined, FileTextOutlined, PlayCircleOutlined, UndoOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Tooltip } from "antd";

import { ActionIcon, CommandBar, HelpPopover } from "../../../components/ui";
import type { SettlementCandidate } from "../../../api/contracts";

export function SettlementBatchToolbar({
  filters,
  pageChoice,
  navigationAction,
  disabled = false,
  checking = false,
  selectedCandidates,
  selectingAll,
  pdfExporting,
  xlsxExporting,
  attachmentsDownloading,
  attachmentCandidateCount,
  batchStarting,
  batchWithdrawing,
  withdrawableCount,
  allSelectedNonInitiative,
  onExportPdf,
  onExportXlsx,
  onDownloadAttachments,
  onWithdraw,
  onInitiate,
  onClearSelection,
}: {
  filters?: ReactNode;
  pageChoice?: ReactNode;
  navigationAction?: ReactNode;
  disabled?: boolean;
  checking?: boolean;
  selectedCandidates: readonly SettlementCandidate[];
  selectingAll: boolean;
  pdfExporting: boolean;
  xlsxExporting: boolean;
  attachmentsDownloading: boolean;
  attachmentCandidateCount: number;
  batchStarting: boolean;
  batchWithdrawing: boolean;
  withdrawableCount: number;
  allSelectedNonInitiative: boolean;
  onExportPdf: () => void;
  onExportXlsx: () => void;
  onDownloadAttachments: () => void;
  onWithdraw: () => void;
  onInitiate: () => void;
  onClearSelection: () => void;
}) {
  const selectedCount = selectedCandidates.length;
  const technicalCount = useMemo(
    () => selectedCandidates.filter((item) => item.feeType === "technical_service").length,
    [selectedCandidates],
  );
  const showBatch = Boolean(
    selectedCount ||
    selectingAll ||
    checking ||
    pdfExporting ||
    xlsxExporting ||
    attachmentsDownloading ||
    batchStarting ||
    batchWithdrawing,
  );
  const empty = disabled || !selectedCount || selectingAll;
  return (
    <CommandBar
      title="结算列表"
      filters={filters}
      className="settlement-action-bar app-command-bar-list"
      ariaLabel="结算批量操作"
      sticky={Boolean(
        selectedCount ||
        selectingAll ||
        pdfExporting ||
        xlsxExporting ||
        attachmentsDownloading ||
        batchStarting ||
        batchWithdrawing,
      )}
      context={
        <>
          <HelpPopover label="结算合表说明">
            同一负责人、同一月份、同一费用类型下的多个伦理号自动合表。饲养费与技术服务费分别出单。勾选后可发起结算、导出或下载附件。全选涵盖当前筛选结果中可选的结算项。
          </HelpPopover>
          {pageChoice}
        </>
      }
      selection={
        selectedCount || selectingAll
          ? {
              count: selectedCount,
              description: selectedCount
                ? `饲养费 ${selectedCount - technicalCount} 项、技术服务费 ${technicalCount} 项`
                : undefined,
              onClear: onClearSelection,
              pending: checking || selectingAll || batchStarting || batchWithdrawing,
              pendingText: checking ? "正在核对跨页结算项…" : selectingAll ? "正在读取筛选结果…" : undefined,
            }
          : undefined
      }
      actions={
        <>
          {navigationAction}
          {showBatch && (
            <Tooltip title={selectedCount && !withdrawableCount ? "所选结算项没有可撤回的流程或无撤回权限" : undefined}>
              <span>
                <Button
                  icon={<UndoOutlined aria-hidden />}
                  danger
                  loading={batchWithdrawing}
                  disabled={empty || !withdrawableCount}
                  onClick={onWithdraw}
                >
                  {withdrawableCount > 1 ? "批量撤回" : "撤回"}
                </Button>
              </span>
            </Tooltip>
          )}
        </>
      }
      responsiveActions={
        showBatch
          ? [
              {
                key: "export-settlement-pdf",
                icon: <DownloadOutlined aria-hidden />,
                label: selectedCount > 1 ? "批量导出 PDF" : "导出 PDF",
                loading: pdfExporting,
                disabled: empty,
                onClick: onExportPdf,
              },
              {
                key: "export-settlement-xlsx",
                icon: <FileTextOutlined aria-hidden />,
                label: selectedCount > 1 ? "批量导出 Excel" : "导出 Excel",
                loading: xlsxExporting,
                disabled: empty,
                onClick: onExportXlsx,
              },
              {
                key: "download-settlement-attachments",
                icon: <ActionIcon name="download" />,
                label: attachmentCandidateCount > 1 ? "批量下载附件" : "下载附件",
                loading: attachmentsDownloading,
                disabled: empty || !attachmentCandidateCount || attachmentsDownloading,
                onClick: onDownloadAttachments,
              },
            ]
          : []
      }
      primaryAction={
        showBatch && (
          <Tooltip title={allSelectedNonInitiative ? "所选结算项均已发起或已登记" : undefined}>
            <span>
              <Button
                icon={<PlayCircleOutlined aria-hidden />}
                loading={batchStarting}
                type="primary"
                disabled={empty || allSelectedNonInitiative}
                onClick={onInitiate}
              >
                {selectedCount > 1 ? "批量发起结算" : "发起结算流程"}
              </Button>
            </span>
          </Tooltip>
        )
      }
    />
  );
}
