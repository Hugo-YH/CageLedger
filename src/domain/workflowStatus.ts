export const workflowProgressLabels: Record<string, string> = {
  in_feeding: "饲养中",
  statement_generated: "已生成",
  statement_sent: "已发起",
  statement_archived: "已登记",
  statement_signed_returned: "已交回登记（历史）",
  submitted_to_finance: "已提交财务（历史）",
};

export const workflowArchiveLabels = {
  unarchived: "未归档",
  archived: "已归档",
};

export interface ReimbursementReturnWorkflow {
  reimbursementFormReturned?: boolean;
  receivedAmount?: number;
  totalAmount?: number;
}

export interface ReimbursementReturnStatus {
  label: string;
  color: string;
}

/** 报销单交回状态：已交回但未全额缴费时给出区分标签。 */
export function reimbursementReturnStatus(workflow: ReimbursementReturnWorkflow): ReimbursementReturnStatus {
  if (!workflow.reimbursementFormReturned) return { label: "报销单 未交回", color: "default" };
  const received = Number(workflow.receivedAmount || 0);
  const total = Number(workflow.totalAmount || 0);
  const fullyPaid = received >= total;
  return fullyPaid
    ? { label: "报销单 已交回", color: "blue" }
    : { label: "报销单 已交回（未全额缴费）", color: "orange" };
}
