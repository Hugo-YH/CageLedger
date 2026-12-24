import { useState } from "react";
import type { IntakeBatchListItem } from "../../../api/contracts";
import type { IntakePrintBatch } from "../../../../contracts/intake";
import { ApiError } from "../../../api/client";
import {
  useConfirmIntakeBatchesReceipt,
  useDeleteIntakeBatch,
  useMarkIntakeBatchesPrinted,
  useRevertIntakeBatchStatus,
} from "../../../api/intake";
import { canConfirmIntakeReceipt, isDirectSampling } from "../../../../domain/intake";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import type { useIntakeSelection } from "./useIntakeSelection";

export function useIntakeBatchActions(selection: ReturnType<typeof useIntakeSelection>, refresh: () => unknown) {
  const feedback = useOperationFeedback();
  const remove = useDeleteIntakeBatch();
  const markBatchesPrinted = useMarkIntakeBatchesPrinted();
  const confirmBatchesReceipt = useConfirmIntakeBatchesReceipt();
  const revertStatus = useRevertIntakeBatchStatus();
  const [bulkNotice, setBulkNotice] = useState("");
  const [bulkNoticeKind, setBulkNoticeKind] = useState<"success" | "error" | "info">("info");
  const [markingPrinted, setMarkingPrinted] = useState(false);
  const [markingReceived, setMarkingReceived] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<IntakeBatchListItem | null>(null);
  const [pendingReceipt, setPendingReceipt] = useState<{ items: IntakeBatchListItem[]; skipped: number } | null>(null);
  const [pendingPrintRevert, setPendingPrintRevert] = useState<IntakeBatchListItem[] | null>(null);
  const [receiptHistory, setReceiptHistory] = useState<IntakeBatchListItem | null>(null);
  const [receiptError, setReceiptError] = useState("");
  const [receiptNeedsReselect, setReceiptNeedsReselect] = useState(false);
  function showBulkNotice(message: string, kind: "success" | "error" | "info" = "info") {
    setBulkNotice(message);
    setBulkNoticeKind(kind);
  }
  async function markPrinted(targets: Pick<IntakePrintBatch, "id" | "intakePurpose" | "status" | "updatedAt">[]) {
    const printable = targets.filter(
      (item) => !isDirectSampling(item) && (item.status === "pending_print" || item.status === "draft"),
    );
    if (!printable.length) {
      void feedback.message.info("选中的批次均未处于待打印状态，无需标记已打印。");
      return;
    }
    setMarkingPrinted(true);
    setBulkNotice("");
    try {
      const response = await markBatchesPrinted.mutateAsync({
        ids: printable.map((item) => item.id),
        expectedVersions: Object.fromEntries(printable.map((item) => [item.id, item.updatedAt])),
      });
      selection.update(response.items);
      const skipped = targets.length - response.items.length;
      setBulkNotice("");
      if (skipped)
        feedback.warning(
          "批次打印标记已完成",
          `已标记 ${response.items.length} 个批次为已打印，另有 ${skipped} 个批次未标记。`,
        );
      else feedback.success("批次已标记为已打印", `共 ${response.items.length} 个批次。`);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        selection.clear();
        void refresh();
      }
      showBulkNotice(error instanceof Error ? error.message : "标记已打印失败", "error");
    } finally {
      setMarkingPrinted(false);
    }
  }
  function beginReceive(targets: IntakeBatchListItem[]) {
    const printable = targets.filter(canConfirmIntakeReceipt);
    if (!printable.length) {
      void feedback.message.info("请选择已打印的入驻饲养批次或待接收的直接取材批次。");
      return;
    }
    setReceiptError("");
    setReceiptNeedsReselect(false);
    setPendingReceipt({ items: printable.map((item) => ({ ...item })), skipped: targets.length - printable.length });
  }
  async function receive(
    actualReceiptDates: Record<string, string>,
    arrivals?: Record<string, { actualQuantity: number }>,
  ) {
    if (!pendingReceipt || markingReceived) return;
    const { items, skipped } = pendingReceipt;
    setMarkingReceived(true);
    setBulkNotice("");
    try {
      const response = await confirmBatchesReceipt.mutateAsync({
        ids: items.map((item) => item.id),
        actualReceiptDates,
        ...(arrivals && { arrivals }),
        expectedVersions: Object.fromEntries(items.map((item) => [item.id, item.updatedAt])),
      });
      selection.remove(response.batches.map((batch) => batch.id));
      setPendingReceipt(null);
      setBulkNotice("");
      const completed = response.batches.filter((batch) => batch.status === "received").length;
      const partial = response.batches.length - completed;
      const missed = skipped + items.length - response.batches.length;
      const summary = [
        completed && `${completed} 个批次已收齐，可在「接收管理 → 接收列表」查看。`,
        partial && `${partial} 个批次部分接收。请弃用本轮余卡，下次到货前按剩余只数打印新码。`,
        missed && `${missed} 个批次未处理，请核对列表。`,
      ]
        .filter(Boolean)
        .join("");
      if (missed) feedback.warning("部分批次未处理", summary);
      else feedback.success(partial ? "已记录本次到货" : "批次已标记为已接收", summary);
    } catch (error) {
      const stale = error instanceof ApiError && error.status === 409;
      setReceiptNeedsReselect(stale);
      setReceiptError(
        stale
          ? "所选批次已更新，请返回列表重新勾选后确认接收。"
          : error instanceof Error
            ? error.message
            : "标记已接收失败",
      );
      setBulkNotice("");
    } finally {
      setMarkingReceived(false);
    }
  }
  function closeReceipt() {
    if (markingReceived) return;
    if (receiptNeedsReselect) {
      selection.clear();
      void refresh();
    }
    setPendingReceipt(null);
  }
  async function revertLatestReceipt() {
    if (!receiptHistory) return;
    try {
      const { items } = await revertStatus.mutateAsync({ action: "receipt", items: [receiptHistory] });
      const restored = items.find((item) => item.id === receiptHistory.id);
      if (!restored) throw new Error("未收到撤回结果，请返回列表核对批次。");
      selection.remove([restored.id]);
      setReceiptHistory(null);
      feedback.success(
        "已撤回最近一次接收",
        `${restored.batchNo} 还剩 ${restored.remainingQuantity} 只待接收，已恢复上次接收时的笼卡。`,
      );
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        selection.remove([receiptHistory.id]);
        void refresh();
      }
      throw error;
    }
  }
  async function confirmPrintRevert() {
    if (!pendingPrintRevert) return;
    setBulkNotice("");
    try {
      const response = await revertStatus.mutateAsync({ action: "print", items: pendingPrintRevert });
      selection.remove(response.items.map((item) => item.id));
      feedback.success("已撤回打印标记", `共 ${response.items.length} 个批次恢复为未打印。`);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        selection.clear();
        void refresh();
      }
      throw error;
    }
  }
  async function confirmDelete() {
    if (!deleteTarget) return;
    await remove.mutateAsync(deleteTarget.id);
    selection.remove([deleteTarget.id]);
    setDeleteTarget(null);
  }
  return {
    bulkNotice,
    bulkNoticeKind,
    showBulkNotice,
    markingPrinted,
    markingReceived,
    revertingPrint: revertStatus.isPending && revertStatus.variables?.action === "print",
    revertingReceipt: revertStatus.isPending && revertStatus.variables?.action === "receipt",
    receiptHistory,
    setReceiptHistory,
    closeReceiptHistory: (stale: boolean) => {
      if (revertStatus.isPending) return;
      if (stale && receiptHistory) {
        selection.remove([receiptHistory.id]);
        void refresh();
      }
      setReceiptHistory(null);
    },
    revertLatestReceipt,
    pendingReceipt,
    pendingPrintRevert,
    receiptError,
    receiptNeedsReselect,
    deleteTarget,
    setDeleteTarget,
    remove,
    markPrinted,
    beginReceive,
    beginPrintRevert: setPendingPrintRevert,
    cancelPrintRevert: () => setPendingPrintRevert(null),
    confirmPrintRevert,
    receive,
    closeReceipt,
    confirmDelete,
    clearScope: () => {
      setReceiptHistory(null);
      setDeleteTarget(null);
      setPendingReceipt(null);
      setPendingPrintRevert(null);
    },
    resetReceipt: () => setPendingReceipt(null),
  };
}
