import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Typography } from "antd";
import { useRef, useState } from "react";

import { useMoveOccupancy } from "../../../api/cages";
import { ApiError } from "../../../api/client";
import { Modal } from "../../../components/ui/Modal";
import { ResponsiveSelect } from "../../../components/ui/ResponsiveSelect";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";

export type OccupancyMoveSource = {
  roomId: string;
  fromSlotId: string;
  sourceCode: string;
  occupancyId: string;
  expectedUpdatedAt: string;
};

export function MoveOccupancyDialog({
  source,
  initialTargetId,
  destinations,
  sourceCurrent,
  refreshing,
  refreshFailed,
  onRefresh,
  onClose,
}: {
  source: OccupancyMoveSource;
  initialTargetId?: string;
  destinations: { label: string; value: string }[];
  sourceCurrent: boolean;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const mutation = useMoveOccupancy(source.roomId);
  const { success } = useOperationFeedback();
  const operation = useLatestRequest();
  const writing = useRef(false);
  const [targetId, setTargetId] = useState(initialTargetId);
  const [error, setError] = useState("");
  const destination = destinations.find((item) => item.value === targetId);
  const blocked = !sourceCurrent || refreshing || refreshFailed;
  const issue =
    error ||
    (!sourceCurrent ? "原笼位的占用已变化，请关闭后重新选择。" : "") ||
    (targetId && !destination && !refreshing ? "所选笼位已不可用，请重新选择。" : "");

  async function confirm() {
    if (!destination || blocked || writing.current) return;
    const isCurrent = operation.begin();
    writing.current = true;
    setError("");
    try {
      await mutation.mutateAsync({
        id: source.occupancyId,
        fromSlotId: source.fromSlotId,
        toSlotId: destination.value,
        expectedUpdatedAt: source.expectedUpdatedAt,
      });
      if (isCurrent()) {
        success("笼位已移动", `${source.sourceCode} → ${destination.label}`);
        onClose();
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setError(cause instanceof Error ? cause.message : "移动失败，请重试。");
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
        setTargetId(undefined);
        await onRefresh();
      }
    } finally {
      writing.current = false;
    }
  }

  const close = () => {
    if (!writing.current) onClose();
  };
  return (
    <Modal
      open
      title="移动笼位"
      width={480}
      okText="确认移动"
      cancelText="取消"
      confirmLoading={mutation.isPending}
      okButtonProps={{ disabled: !destination || blocked }}
      cancelButtonProps={{ disabled: mutation.isPending }}
      onOk={() => void confirm()}
      onCancel={close}
    >
      <Flex gap={12} vertical>
        <Typography.Text>起始笼位：{source.sourceCode}</Typography.Text>
        <Typography.Text type="secondary">将当前整条占用移动到同一饲养间的空位。</Typography.Text>
        <label htmlFor="cage-move-destination">目标笼位</label>
        <ResponsiveSelect<string>
          aria-label="目标笼位"
          id="cage-move-destination"
          disabled={mutation.isPending || blocked || !destinations.length}
          options={destinations}
          placeholder={destinations.length ? "请选择空笼位" : "当前饲养间没有可用空位"}
          value={destination?.value}
          onChange={(value) => {
            setTargetId(value);
            setError("");
          }}
        />
        {issue ? <Alert type="error" showIcon title={issue} /> : null}
        {refreshFailed ? (
          <Alert
            type="error"
            showIcon
            title="笼位状态更新失败"
            action={
              <Button loading={refreshing} onClick={() => void onRefresh()}>
                重试
              </Button>
            }
          />
        ) : null}
      </Flex>
    </Modal>
  );
}
