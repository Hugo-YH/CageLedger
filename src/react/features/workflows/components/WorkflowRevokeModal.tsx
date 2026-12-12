import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { useRef, useState } from "react";

import { type BillingWorkflow, useAdvanceWorkflow } from "../../../api/workflows";
import { useAsyncFormAction } from "../../../hooks/useAsyncFormAction";

export interface WorkflowRevokeTarget {
  workflow: BillingWorkflow;
  toStatus: string;
}

export function WorkflowRevokeModal({
  target,
  onCancel,
}: {
  target: WorkflowRevokeTarget | null;
  onCancel: () => void;
}) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const cancel = () => {
    if (!busy.current) onCancel();
  };
  const pendingChanged = (value: boolean) => {
    busy.current = value;
    setPending(value);
  };
  return (
    <Modal
      destroyOnHidden
      footer={null}
      open={Boolean(target)}
      title="撤回结算流程"
      rootClassName="app-modal-root workflow-revoke-modal"
      closable={pending ? { disabled: true } : true}
      keyboard={!pending}
      mask={{ closable: !pending }}
      onCancel={cancel}
    >
      {target ? (
        <WorkflowRevokeForm
          key={target.workflow.id}
          target={target}
          onCancel={cancel}
          onDone={onCancel}
          onPendingChange={pendingChanged}
        />
      ) : null}
    </Modal>
  );
}

function WorkflowRevokeForm({
  target,
  onCancel,
  onDone,
  onPendingChange,
}: {
  target: WorkflowRevokeTarget;
  onCancel: () => void;
  onDone: () => void;
  onPendingChange: (value: boolean) => void;
}) {
  const feedback = useOperationFeedback();
  const [reason, setReason] = useState("");
  const advance = useAdvanceWorkflow();
  const action = useAsyncFormAction("撤回失败，请重试");
  function submit() {
    if (!reason.trim() || action.isPending()) return;
    onPendingChange(true);
    void action
      .run(
        () =>
          advance.mutateAsync({
            workflowId: target.workflow.id,
            toStatus: target.toStatus,
            note: reason.trim(),
          }),
        () => {
          feedback.success("结算流程已撤回", `${target.workflow.month} · ${target.workflow.pi}`);
          onDone();
        },
      )
      .finally(() => onPendingChange(false));
  }
  return (
    <>
      <Typography.Paragraph type="secondary">
        {target.toStatus === "statement_generated"
          ? "流程将退回已生成状态，可重新发起。"
          : "流程将退回等待交回登记状态，原登记信息保留。"}
      </Typography.Paragraph>
      {action.error ? <Alert role="alert" showIcon title={action.error} type="error" /> : null}
      <label htmlFor="workflow-revoke-reason">撤回原因</label>
      <Input.TextArea
        id="workflow-revoke-reason"
        disabled={action.pending}
        maxLength={500}
        showCount
        placeholder="请填写撤回原因"
        rows={3}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <Flex justify="flex-end" gap={8} style={{ marginTop: 16 }}>
        <Button disabled={action.pending} onClick={onCancel}>
          取消
        </Button>
        <Button danger type="primary" loading={action.pending} disabled={!reason.trim()} onClick={submit}>
          确认撤回
        </Button>
      </Flex>
    </>
  );
}
