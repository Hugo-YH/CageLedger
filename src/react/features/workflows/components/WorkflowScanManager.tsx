import { Alert, Flex, Typography } from "antd";
import { useState } from "react";

import { formatPersonNames } from "../../../../domain/personNames";
import type { BillingWorkflow } from "../../../api/workflows";
import { Modal } from "../../../components/ui/Modal";
import { ModalPresence } from "../../../components/ui/ModalPresence";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useWorkflowScans } from "./useWorkflowScans";
import { WorkflowScanReadWarning, WorkflowScanUpload } from "./WorkflowScanUpload";

export function WorkflowScanManager({ workflow }: { workflow: BillingWorkflow }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {workflow.workflowStatus === "statement_archived" && (
        <Button size="small" onClick={() => setOpen(true)}>
          管理扫描件
        </Button>
      )}
      <ModalPresence>
        {open && <ScanDialog key={workflow.id} target={workflow} close={() => setOpen(false)} />}
      </ModalPresence>
    </>
  );
}

function ScanDialog({ target, close }: { target: BillingWorkflow; close: () => void }) {
  const scans = useWorkflowScans(target);
  const label = target.sourceType === "pi_merged_technical_service" ? "技术服务费结算单扫描件" : "饲养费结算单扫描件";
  const receipt = scans.field("reimbursement", "报销单扫描件");
  return (
    <Modal
      open
      title={`管理扫描件 · ${target.month} ${formatPersonNames(target.pi)}`}
      width={640}
      keyboard={!scans.pending}
      mask={{ closable: !scans.pending }}
      closable={scans.pending ? { disabled: true } : true}
      onCancel={() => {
        if (!scans.pending) close();
      }}
      footer={
        <Button type="primary" disabled={scans.pending} onClick={close}>
          完成
        </Button>
      }
    >
      <Flex vertical gap={12}>
        {!scans.readOnly && (
          <Typography.Text type="secondary">上传或删除立即生效，不改变单据的登记状态。</Typography.Text>
        )}
        {scans.error && <Alert role="alert" type="error" showIcon title={scans.error} />}
        <WorkflowScanReadWarning query={scans.query} />
        <Typography.Text strong>{label}</Typography.Text>
        <WorkflowScanUpload {...scans.field("settlement", label)} />
        {(target.reimbursementRequired ?? target.totalAmount > 0) || receipt.attachments.length ? (
          <>
            <Typography.Text strong>{receipt.label}</Typography.Text>
            <WorkflowScanUpload {...receipt} />
          </>
        ) : null}
      </Flex>
    </Modal>
  );
}
