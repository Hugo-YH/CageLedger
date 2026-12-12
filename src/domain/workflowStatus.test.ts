import { describe, expect, it } from "vitest";

import { reimbursementReturnStatus, statementReturnState, workflowUnlockStatus } from "./workflowStatus";

describe("reimbursementReturnStatus", () => {
  it("未交回时标记为报销单未交回", () => {
    expect(
      reimbursementReturnStatus({ reimbursementFormReturned: false, receivedAmount: 0, totalAmount: 500 }),
    ).toEqual({ label: "报销单 未交回", color: "default" });
  });

  it("已交回且全额缴费时标记为已交回", () => {
    expect(
      reimbursementReturnStatus({ reimbursementFormReturned: true, receivedAmount: 500, totalAmount: 500 }),
    ).toEqual({ label: "报销单 已交回", color: "blue" });
  });

  it("已交回但未全额缴费时区分标记", () => {
    expect(
      reimbursementReturnStatus({ reimbursementFormReturned: true, receivedAmount: 300, totalAmount: 500 }),
    ).toEqual({ label: "报销单 已交回（未全额缴费）", color: "orange" });
  });
});

describe("workflow document states", () => {
  it("prefers the recorded state over legacy booleans", () => {
    expect(
      statementReturnState({
        workflowStatus: "statement_locked",
        statementReturnStatus: "unrecorded",
        signedStatementReturned: false,
      }),
    ).toBe("unrecorded");
    expect(
      reimbursementReturnStatus({ reimbursementReturnStatus: "unrecorded", reimbursementFormReturned: false }),
    ).toEqual({ label: "报销单 未登记", color: "default" });
    expect(reimbursementReturnStatus({ totalAmount: 0 }, true).label).toBe("无需报销");
  });
  it("preserves pre-lock progress and supports older responses", () => {
    expect(workflowUnlockStatus({ unlockStatus: "statement_sent", lockedFromStatus: "statement_archived" })).toBe(
      "statement_sent",
    );
    expect(workflowUnlockStatus({ lockedFromStatus: "statement_archived" })).toBe("statement_archived");
    expect(statementReturnState({ workflowStatus: "statement_sent", signedStatementReturned: false })).toBe(
      "unrecorded",
    );
    expect(statementReturnState({ workflowStatus: "statement_archived", signedStatementReturned: false })).toBe(
      "pending",
    );
  });
});
