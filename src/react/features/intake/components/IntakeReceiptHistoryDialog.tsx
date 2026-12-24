import { Alert, Flex, Typography } from "antd";
import { useState } from "react";

import type { IntakeBatchListItem } from "../../../api/contracts";
import { useIntakeBatchDetail } from "../../../api/intake";
import { ConfirmDialog, PageSkeleton, PageState } from "../../../components/WorkspaceUi";
import { ActionIcon, Modal, ModalPresence } from "../../../components/ui";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";

export function IntakeReceiptHistoryDialog({
  item,
  pending,
  onClose,
  onRevert,
}: {
  item: IntakeBatchListItem;
  pending: boolean;
  onClose: (stale: boolean) => void;
  onRevert: () => Promise<void>;
}) {
  const query = useIntakeBatchDetail(item.id);
  const batch = query.data?.item;
  const [confirmation, setConfirmation] = useState("");
  const stale = Boolean(batch && (batch.id !== item.id || batch.updatedAt !== item.updatedAt));
  const last = batch?.receipts.at(-1);
  const ready = last && !stale && !query.isFetching && !query.isError && last.actualQuantity != null;
  const close = () => onClose(stale || query.isError);
  return (
    <Modal
      open
      title="接收记录"
      aria-label="接收记录"
      width={560}
      closable={!pending}
      keyboard={!pending}
      mask={{ closable: !pending }}
      onCancel={close}
      footer={
        <Flex justify="end" gap={8} wrap>
          <Button disabled={pending} onClick={close}>
            {stale ? "返回列表刷新" : "关闭"}
          </Button>
          <Button
            danger
            icon={<ActionIcon name="undo" />}
            disabled={!ready}
            loading={pending}
            onClick={() => {
              if (!ready) return;
              setConfirmation(
                `撤回 ${item.batchNo} 在 ${last.actualReceiptDate} 实收的 ${last.actualQuantity} 只，恢复当时的笼卡。若已打印下一轮纸卡，请现场弃用。`,
              );
            }}
          >
            撤回最近一次
          </Button>
        </Flex>
      }
    >
      <Flex data-feature="intake" vertical gap={12}>
        <Typography.Text strong>{item.batchNo}</Typography.Text>
        {query.isError ? (
          <PageState title="接收记录加载失败" detail={query.error.message} retry={() => void query.refetch()} />
        ) : query.isFetching || !batch ? (
          <PageSkeleton compact label="接收记录" variant="table" />
        ) : stale ? (
          <Alert type="warning" showIcon title="批次已更新，请返回列表刷新后重新查看。" />
        ) : (
          <>
            <Typography.Text>
              预约 {batch.quantity} 只，已收 {batch.receivedQuantity} 只，剩余 {batch.remainingQuantity} 只。
            </Typography.Text>
            <div className="intake-receipt-rows">
              {batch.receipts.map((entry, index) => (
                <Flex key={entry.id ?? index} vertical className="intake-history-entry">
                  <Typography.Text strong>
                    第 {index + 1} 次 · {entry.actualReceiptDate}
                  </Typography.Text>
                  <Typography.Text>
                    实收 {entry.actualQuantity ?? "—"} 只 · 确认人 {entry.confirmedBy || "—"}
                  </Typography.Text>
                </Flex>
              ))}
            </div>
          </>
        )}
      </Flex>
      <ModalPresence>
        {confirmation ? (
          <ConfirmDialog
            key="revert-receipt"
            title="撤回最近一次接收"
            message={confirmation}
            danger
            pending={pending}
            confirmLabel="确认撤回"
            onCancel={() => setConfirmation("")}
            onConfirm={onRevert}
          />
        ) : null}
      </ModalPresence>
    </Modal>
  );
}
