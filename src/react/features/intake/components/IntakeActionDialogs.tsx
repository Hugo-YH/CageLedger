import { ActionButton, ModalPresence } from "../../../components/ui";
import { ConfirmDialog, ModalShell } from "../../../components/WorkspaceUi";
import type { useIntakeBatchActions } from "../hooks/useIntakeBatchActions";
import type { useIntakePrintActions } from "../hooks/useIntakePrintActions";
import type { useIntakeRecognitionMerge } from "../hooks/useIntakeRecognitionMerge";
import type { useIntakeSaveFlow } from "../hooks/useIntakeSaveFlow";
import { IntakeDuplicateConfirmDialog } from "./IntakeDuplicateConfirmDialog";
import { IntakePrintConfirmDialog } from "./IntakePrintConfirmDialog";
import { IntakeReceiptConfirmDialog } from "./IntakeReceiptConfirmDialog";
import { IntakeReceiptHistoryDialog } from "./IntakeReceiptHistoryDialog";
import { IntakeReviewDialog } from "./IntakeReviewDialog";

export function IntakeActionDialogs({
  actions,
  printer,
  saves,
  merge,
}: {
  actions: ReturnType<typeof useIntakeBatchActions>;
  printer: ReturnType<typeof useIntakePrintActions>;
  saves: ReturnType<typeof useIntakeSaveFlow>;
  merge: ReturnType<typeof useIntakeRecognitionMerge>;
}) {
  const receipt = actions.pendingReceipt;
  const print = printer.pendingPrint;
  const duplicate = saves.pendingDuplicate;
  const preview = merge.state?.result;
  return (
    <>
      <ModalPresence>
        {actions.deleteTarget ? (
          <ModalShell
            key={actions.deleteTarget.id}
            ariaLabel="删除待接收批次"
            onClose={() => actions.setDeleteTarget(null)}
          >
            <div className="modal-shell-head">
              <div>
                <h2 id="delete-intake-title">删除待接收批次</h2>
                <p>{actions.deleteTarget.batchNo}</p>
              </div>
            </div>
            <div className="modal-shell-body">
              <p>删除后，该批次及关联的待进驻任务会一并移除。</p>
            </div>
            <div className="modal-shell-actions">
              <ActionButton onClick={() => actions.setDeleteTarget(null)}>取消</ActionButton>
              <ActionButton
                disabled={actions.remove.isPending}
                loading={actions.remove.isPending}
                tone="destructive"
                onClick={actions.confirmDelete}
              >
                确认删除
              </ActionButton>
            </div>
          </ModalShell>
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {actions.pendingPrintRevert ? (
          <ConfirmDialog
            title="撤回打印"
            message={`将 ${actions.pendingPrintRevert.length} 个批次的本轮打印状态恢复为未打印，原笼卡、二维码和接收记录保留。`}
            confirmLabel="确认撤回"
            pending={actions.revertingPrint}
            onCancel={actions.cancelPrintRevert}
            onConfirm={actions.confirmPrintRevert}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {actions.receiptHistory ? (
          <IntakeReceiptHistoryDialog
            key={actions.receiptHistory.id}
            item={actions.receiptHistory}
            pending={actions.revertingReceipt}
            onClose={actions.closeReceiptHistory}
            onRevert={actions.revertLatestReceipt}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {receipt ? (
          <IntakeReceiptConfirmDialog
            key={receipt.items.map((item) => item.id).join(",")}
            items={receipt.items}
            pending={actions.markingReceived}
            error={actions.receiptError}
            blocked={actions.receiptNeedsReselect}
            onClose={actions.closeReceipt}
            onConfirm={actions.receive}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {print ? (
          <IntakePrintConfirmDialog
            key={print.batches.map((batch) => batch.id).join(",")}
            job={print}
            onClose={printer.close}
            onPrint={(fillBlanks) => void printer.executePrint(print, fillBlanks)}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {preview && (preview.total > 0 || preview.outcome !== "unmatched" || preview.sourceIssues.length > 0) ? (
          <IntakeReviewDialog
            key={preview.items.map((candidate) => candidate.item.id).join(",")}
            preview={preview}
            incoming={merge.state!.incoming}
            images={merge.state!.images}
            pending={merge.state!.checking || merge.state!.saving || saves.mutation.isPending}
            checking={merge.state!.checking}
            error={merge.state!.saveError || merge.state!.error}
            blocked={merge.state!.needsRefresh}
            requestedResolutions={
              merge.state!.resolutionCandidateId
                ? {
                    candidateId: merge.state!.resolutionCandidateId,
                    values: merge.state!.resolutions,
                  }
                : undefined
            }
            onClose={merge.close}
            onConfirm={(id) => void merge.confirm(id)}
            onRefresh={merge.retry}
            onAcknowledge={merge.acknowledge}
            onEdit={merge.edit}
            canCreateAnother={Boolean(duplicate)}
            createAnotherPending={saves.mutation.isPending}
            onCreateAnother={() => void saves.confirmDuplicate()}
            onResolve={(id, field, value) => void merge.resolveField(id, field, value)}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {duplicate && !duplicate.details.review ? (
          <IntakeDuplicateConfirmDialog
            key={duplicate.details.confirmationToken}
            details={duplicate.details}
            error={duplicate.error}
            pending={saves.mutation.isPending}
            onClose={saves.dismissDuplicate}
            onConfirm={() => void saves.confirmDuplicate()}
          />
        ) : null}
      </ModalPresence>
    </>
  );
}
