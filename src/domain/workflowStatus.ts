export const documentReturnLabels = {
  returned: "已交回",
  pending: "未交回",
  unrecorded: "未登记",
  not_required: "无需报销",
};

/** Prefer the server's unlock target over legacy lock and return fields. */
export function workflowUnlockStatus(workflow: {
  unlockStatus?: "statement_sent" | "statement_archived";
  lockedFromStatus?: string;
  signedStatementReturned?: boolean;
}) {
  if (workflow.unlockStatus) return workflow.unlockStatus;
  if (workflow.lockedFromStatus === "statement_sent" || workflow.lockedFromStatus === "statement_archived")
    return workflow.lockedFromStatus;
  return workflow.signedStatementReturned ? "statement_archived" : "statement_sent";
}

export const workflowArchiveLabels = {
  unarchived: "未归档",
  archived: "已归档",
};

type ReturnState = Exclude<keyof typeof documentReturnLabels, "not_required">;

// Older list responses do not have explicit return states.
function legacyReturnState(status?: string, returned?: boolean): ReturnState {
  if ((status && status !== "statement_archived" && status !== "statement_locked") || returned == null)
    return "unrecorded";
  return returned ? "returned" : "pending";
}

export function statementReturnState(workflow: {
  workflowStatus: string;
  statementReturnStatus?: ReturnState;
  signedStatementReturned?: boolean;
}) {
  return workflow.statementReturnStatus ?? legacyReturnState(workflow.workflowStatus, workflow.signedStatementReturned);
}

export interface ReimbursementReturnWorkflow {
  workflowStatus?: string;
  reimbursementReturnStatus?: keyof typeof documentReturnLabels;
  reimbursementRequired?: boolean;
  reimbursementFormReturned?: boolean;
  receivedAmount?: number;
  totalAmount?: number;
}

export function reimbursementReturnState(workflow: ReimbursementReturnWorkflow) {
  if (workflow.reimbursementReturnStatus) return workflow.reimbursementReturnStatus;
  if (workflow.reimbursementRequired === false || (workflow.totalAmount != null && workflow.totalAmount <= 0))
    return "not_required";
  return legacyReturnState(workflow.workflowStatus, workflow.reimbursementFormReturned);
}

export interface ReimbursementReturnStatus {
  label: string;
  color: string;
}

/** 报销单交回状态：已交回但未全额缴费时给出区分标签。 */
export function reimbursementReturnStatus(
  workflow: ReimbursementReturnWorkflow,
  inColumn = false,
): ReimbursementReturnStatus {
  const prefix = inColumn ? "" : "报销单 ";
  const state = reimbursementReturnState(workflow);
  if (state !== "returned") return { label: prefix + documentReturnLabels[state], color: "default" };
  const received = Number(workflow.receivedAmount || 0);
  const total = Number(workflow.totalAmount || 0);
  const fullyPaid = received >= total;
  return fullyPaid
    ? { label: prefix + documentReturnLabels.returned, color: "blue" }
    : { label: prefix + documentReturnLabels.returned + "（未全额缴费）", color: "orange" };
}
