import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useContext, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SessionUser } from "../../../api/contracts";
import type { BillingWorkflow } from "../../../api/workflows";
import { BillingWorkflowPanel } from "./BillingWorkflowPanel";
import { WorkflowLockContext } from "./workflowLockContext";

const api = vi.hoisted(() => ({ batch: vi.fn(), advance: vi.fn(), refetch: vi.fn() }));
const feedback = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn() }));
const tasks = vi.hoisted(() => ({
  start: vi.fn(),
  update: vi.fn(),
  complete: vi.fn(),
  partial: vi.fn(),
  fail: vi.fn(),
}));
const items = ["one", "two"].map(
  (id) =>
    ({
      id,
      pi: id === "one" ? "负责人甲" : "负责人乙",
      month: "2026-11",
      workflowStatus: "statement_sent",
    }) as BillingWorkflow,
);
let resultPage = items;
let fetching = false;
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => feedback }));
vi.mock("../../../components/TaskFeedbackContext", () => ({ useTaskFeedback: () => tasks }));
vi.mock("../../../hooks/useListPageBounds", () => ({ useListPageBounds: () => {} }));
vi.mock("../../../hooks/useSelectionScope", () => ({ useSelectionScope: () => {} }));
vi.mock("../../../state/workspaceMemory", () => ({
  useWorkspaceMemory: (_key: string, initial: unknown) => useState(initial),
  useWorkspaceScroll: () => {},
}));
vi.mock("../../../api/useBatchAdvanceWorkflow", () => ({
  useBatchAdvanceWorkflow: () => ({ run: api.batch, completed: 0 }),
}));
vi.mock("../../../api/workflows", () => ({
  useBillingWorkflows: () => ({
    data: { items: resultPage, page: { total: resultPage.length, limit: 10, offset: 0 } },
    isFetching: fetching,
    isSuccess: true,
    refetch: api.refetch,
  }),
  useAdvanceWorkflow: () => ({ mutateAsync: api.advance }),
}));
vi.mock("../../../components/WorkspaceUi", () => ({ Pager: () => null }));
vi.mock("../../../components/ui/ListViewControls", () => ({ ListViewControls: () => null }));
vi.mock("../../../components/ui", () => ({
  CommandBar: ({ primaryAction, context }: { primaryAction: ReactNode; context: ReactNode }) => (
    <>
      {context}
      {primaryAction}
    </>
  ),
  HelpPopover: () => null,
}));
vi.mock("../../../components/ui/ResponsiveSelect", () => ({
  ResponsiveSelect: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <select aria-label="费用类型" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">全部费用</option>
      <option value="feeding">饲养费</option>
    </select>
  ),
}));
vi.mock("../../../components/BatchFailureDetails", () => ({
  BatchFailureDetails: ({ failures }: { failures: string[] }) => (
    <ul>
      {failures.map((failure) => (
        <li key={failure}>{failure}</li>
      ))}
    </ul>
  ),
}));
vi.mock("./LedgerListShared", () => ({ QueryFeedback: () => null }));
vi.mock("./WorkflowRegistrationModal", () => ({ WorkflowRegistrationModal: () => null }));
vi.mock("./WorkflowDetailModal", () => ({ WorkflowDetailModal: () => null }));
vi.mock("./WorkflowReimbursementRecordingModal", () => ({ WorkflowReimbursementRecordingModal: () => null }));
vi.mock("./WorkflowRevokeModal", () => ({ WorkflowRevokeModal: () => null }));
vi.mock("./BillingWorkflowTable", () => ({
  BillingWorkflowTable: ({ onToggleAllLockable }: { onToggleAllLockable: () => void }) => {
    const lock = useContext(WorkflowLockContext);
    return (
      <>
        <button onClick={onToggleAllLockable}>选择两条</button>
        <button
          onClick={() =>
            void lock?.onAdvance({ workflowId: "one", toStatus: "statement_locked", note: "锁定结算流程" })
          }
        >
          锁定一条
        </button>
      </>
    );
  },
}));
vi.mock("antd", () => ({
  Button: ({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
  Popconfirm: ({ children, onConfirm }: { children: ReactNode; onConfirm: () => void }) => (
    <>
      {children}
      <button onClick={onConfirm}>确认批量锁定</button>
    </>
  ),
  Alert: ({ title, description }: { title: ReactNode; description: ReactNode }) => (
    <div role="alert">
      {title}
      {description}
    </div>
  ),
  Select: () => null,
  Tag: () => null,
}));
beforeEach(() => {
  resultPage = items;
  fetching = false;
  tasks.start.mockReturnValue("batch-task");
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const user = { id: "admin", role: "admin", billingLockAllowed: true } as SessionUser;
function selectBatch() {
  render(<BillingWorkflowPanel user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "选择两条" }));
  fireEvent.click(screen.getByRole("button", { name: "确认批量锁定" }));
}

it("stops a pending confirmation during refresh and drops invisible workflows in a complete response", () => {
  const view = render(<BillingWorkflowPanel user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "选择两条" }));
  fetching = true;
  view.rerender(<BillingWorkflowPanel user={user} />);
  expect(screen.getByRole("button", { name: "批量锁定" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "确认批量锁定" }));
  expect(api.batch).not.toHaveBeenCalled();
  resultPage = [];
  fetching = false;
  view.rerender(<BillingWorkflowPanel user={user} />);
  expect(screen.queryByRole("button", { name: "确认批量锁定" })).toBeNull();
  expect(feedback.info).toHaveBeenCalledWith("可锁定范围已变化", expect.stringContaining("2 条"));
});

it("finishes a successful batch in one task notification without a page success banner", async () => {
  api.batch.mockResolvedValue({ completed: items.map((item) => ({ workflowId: item.id })), failures: [] });
  selectBatch();
  await waitFor(() =>
    expect(tasks.complete).toHaveBeenCalledWith("batch-task", "已锁定 2 条结算流程。", "结算流程已批量锁定"),
  );
  expect(api.batch).toHaveBeenCalledWith(
    items.map((item) => ({ workflowId: item.id, toStatus: "statement_locked", note: "批量锁定结算流程" })),
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("uses a partial task result and retains the failed workflow details", async () => {
  api.batch.mockResolvedValue({
    completed: [{ workflowId: "one" }],
    failures: [{ item: { workflowId: "two" }, message: "没有锁定权限" }],
  });
  selectBatch();
  await screen.findByText("负责人乙（没有锁定权限）");
  expect(tasks.partial).toHaveBeenCalledOnce();
  expect(tasks.complete).not.toHaveBeenCalled();
});

it("keeps failed batch details without restoring selection after changing the fee scope", async () => {
  let finish!: (result: unknown) => void;
  api.batch.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  selectBatch();
  fireEvent.change(screen.getByRole("combobox", { name: "费用类型" }), { target: { value: "feeding" } });
  fireEvent.change(screen.getByRole("combobox", { name: "费用类型" }), { target: { value: "" } });
  finish({ completed: [], failures: [{ item: { workflowId: "two" }, message: "没有锁定权限" }] });
  await screen.findByText("负责人乙（没有锁定权限）");
  expect(screen.queryByRole("button", { name: /^批量锁定$/ })).not.toBeInTheDocument();
});

it("excludes a successful individual lock from the next batch", async () => {
  api.advance.mockResolvedValueOnce({});
  api.batch.mockResolvedValueOnce({ completed: [{ workflowId: "two" }], failures: [] });
  render(<BillingWorkflowPanel user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "选择两条" }));
  fireEvent.click(screen.getByRole("button", { name: "锁定一条" }));
  await waitFor(() => expect(feedback.success).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "确认批量锁定" }));
  await waitFor(() => expect(api.batch).toHaveBeenCalledWith([expect.objectContaining({ workflowId: "two" })]));
});

it("keeps a single lock failure local and emits success only after the write succeeds", async () => {
  api.advance.mockRejectedValueOnce(new Error("版本已变化")).mockResolvedValueOnce({});
  render(<BillingWorkflowPanel user={user} />);
  fireEvent.click(screen.getByRole("button", { name: "锁定一条" }));
  await screen.findByText("版本已变化");
  expect(feedback.success).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "锁定一条" }));
  await waitFor(() => expect(feedback.success).toHaveBeenCalledWith("结算流程已锁定", "2026-11 · 负责人甲"));
  expect(api.advance).toHaveBeenCalledTimes(2);
});
