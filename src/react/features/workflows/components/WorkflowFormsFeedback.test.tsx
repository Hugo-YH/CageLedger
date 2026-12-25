import { act, cleanup, fireEvent, render as renderView, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IsolatedAntStyles } from "../../../../test/IsolatedAntStyles";

import type { BillingWorkflow, BillingWorkflowAttachment } from "../../../api/workflows";
import type * as Workflows from "../../../api/workflows";
import { WorkflowRegistrationModal } from "./WorkflowRegistrationModal";
import { WorkflowReimbursementRecordingModal } from "./WorkflowReimbursementRecordingModal";
import { WorkflowRevokeModal } from "./WorkflowRevokeModal";
import { DialogActivityContext } from "../../../state/dialogActivity";

function render(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderView(node, {
    wrapper: ({ children }) => (
      <IsolatedAntStyles>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </IsolatedAntStyles>
    ),
  });
}
const api = vi.hoisted(() => ({
  advance: vi.fn(),
  record: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  funding: vi.fn(),
  savedScans: vi.fn(),
  refetchFunding: vi.fn(),
  fundingError: false,
  known: true,
}));
const feedback = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => feedback }));
vi.mock("../../../api/workflows", async (importOriginal) => {
  const actual = await importOriginal<typeof Workflows>();
  return {
    useAdvanceWorkflow: () => ({ mutateAsync: api.advance }),
    recordWorkflowReimbursement: api.record,
    uploadWorkflowAttachment: api.upload,
    deleteWorkflowAttachment: api.remove,
    useWorkflowRegistrationAttachments: (id: string) => {
      const query = actual.useWorkflowRegistrationAttachments(id, false);
      const saved = api.savedScans();
      return { ...saved, data: query.data ?? saved.data };
    },
    useWorkflowFundingBookOptions: (id: string, enabled = true) => {
      api.funding(id, enabled);
      return {
        data:
          enabled && !api.fundingError
            ? {
                items: api.known ? [{ value: "FUND-1", label: "FUND-1" }] : [],
                piFundingBookOptions: [],
                piFundingBookNos: api.known ? ["FUND-1"] : [],
              }
            : undefined,
        isError: enabled && api.fundingError,
        isFetching: false,
        refetch: api.refetchFunding,
      };
    },
  };
});
vi.mock("../../../components/ui/Modal", () => ({
  Modal: ({
    children,
    open,
    title,
    onOk,
    okText,
    onCancel,
    closable,
    keyboard,
    mask,
  }: {
    children: ReactNode;
    open: boolean;
    title: ReactNode;
    onOk?: () => void;
    okText?: string;
    onCancel?: () => void;
    closable?: boolean | { disabled?: boolean };
    keyboard?: boolean;
    mask?: boolean | { closable?: boolean };
  }) =>
    open ? (
      <section role="dialog">
        {title}
        {onCancel ? (
          <>
            <button
              type="button"
              aria-label="关闭弹窗"
              disabled={closable === false || (typeof closable === "object" && closable.disabled)}
              onClick={onCancel}
              onKeyDown={(event) => {
                if (event.key === "Escape" && keyboard !== false) onCancel();
              }}
            />
            <button
              type="button"
              aria-label="点击遮罩"
              disabled={typeof mask === "object" && mask.closable === false}
              onClick={onCancel}
            />
          </>
        ) : null}
        {children}
        {onOk ? (
          <button type="button" onClick={onOk}>
            {okText}
          </button>
        ) : null}
      </section>
    ) : null,
}));
function mockViewport(mobile: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: mobile && query.includes("max-width"),
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
}
class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(globalThis, "ResizeObserver", { writable: true, value: ResizeObserverMock });
beforeEach(() => {
  mockViewport(false);
  api.known = true;
  api.fundingError = false;
  api.funding.mockClear();
  api.refetchFunding.mockResolvedValue({});
  api.savedScans.mockReturnValue({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function savedScan(kind: BillingWorkflowAttachment["kind"]): BillingWorkflowAttachment {
  return {
    id: `scan-${kind}`,
    workflowId: "workflow",
    kind,
    originalName: `${kind}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 12,
    createdAt: "2026-11-01",
  };
}

const target = {
  id: "workflow",
  month: "2026-11",
  pi: "负责人甲",
  totalAmount: 25.5,
  sourceType: "pi_merged",
  signedStatementReturned: true,
  signedStatementNote: "签字件",
  reimbursementFormReturned: true,
  reimbursementFormNote: "报销备注",
  reimbursementForms: [{ formNo: "BX-001", amount: 25.5, fundingBookNo: "FUND-1" }],
  attachments: [savedScan("settlement"), savedScan("reimbursement")],
} as BillingWorkflow;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function renderWorkflowForm(kind: "registration" | "recording", cancel: () => void) {
  return render(
    kind === "registration" ? (
      <WorkflowRegistrationModal target={target} onCancel={cancel} onRegistered={vi.fn()} />
    ) : (
      <WorkflowReimbursementRecordingModal target={target} onCancel={cancel} onRecorded={vi.fn()} />
    ),
  );
}

function closeControls(dialog: HTMLElement) {
  const scope = within(dialog);
  return {
    cancel: scope.getByRole("button", { name: /取\s*消/ }),
    close: scope.getByLabelText("关闭弹窗", { selector: "button" }),
    mask: scope.getByLabelText("点击遮罩", { selector: "button" }),
  };
}

function expectCloseBlocked(cancel: ReturnType<typeof vi.fn>, controls = closeControls(screen.getByRole("dialog"))) {
  for (const button of Object.values(controls)) {
    expect(button).toBeVisible();
    expect(button).toBeDisabled();
    fireEvent.click(button);
  }
  fireEvent.keyDown(controls.close, { key: "Escape" });
  expect(cancel).not.toHaveBeenCalled();
}

it.each([
  ["registration", false],
  ["recording", false],
  ["registration", true],
  ["recording", true],
] as const)(
  "blocks every close path during %s saving and restores closing with the draft after a failure (mobile=%s)",
  async (kind, mobile) => {
    if (mobile) mockViewport(true);
    const write = deferred<unknown>();
    const action = kind === "registration" ? api.advance : api.record;
    action.mockReturnValueOnce(write.promise);
    const cancel = vi.fn();
    // Hold this form's controls through validation, the write and the failed response.
    // Never rediscover a different mounted dialog after the asynchronous boundary.
    const { container } = renderWorkflowForm(kind, cancel);
    const dialog = within(container).getByRole("dialog");
    const fields = within(dialog);
    const controls = closeControls(dialog);
    expect(controls.cancel).toHaveClass(mobile ? "adm-button" : "ant-btn");
    const draft = fields.getByPlaceholderText("报销单号");
    fireEvent.change(draft, { target: { value: "KEEP-DRAFT" } });
    if (kind === "recording") {
      fireEvent.change(fields.getByPlaceholderText("金额（元）"), { target: { value: "25.5" } });
      if (mobile) {
        fireEvent.click(fields.getByRole("button", { name: "经费本编号" }));
        fireEvent.click(await screen.findByText("FUND-1"));
      } else {
        fireEvent.change(fields.getByRole("combobox"), { target: { value: "FUND-1" } });
      }
    }
    if (kind === "registration") {
      const form = dialog.querySelector("form");
      if (!form) throw new Error("缺少交回登记表单");
      fireEvent.submit(form);
    } else {
      fireEvent.click(fields.getByRole("button", { name: "保存补录" }));
    }
    expectCloseBlocked(cancel, controls);
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expectCloseBlocked(cancel, controls);

    await act(async () => {
      write.reject(new Error("保存未完成，请重试"));
      await write.promise.catch(() => undefined);
    });
    expect(await fields.findByText("保存未完成，请重试")).toBeVisible();
    expect(fields.getByPlaceholderText("报销单号")).toBe(draft);
    expect(draft).toHaveValue("KEEP-DRAFT");
    for (const control of Object.values(controls)) {
      expect(control).toBeVisible();
      expect(control).toBeEnabled();
    }
    fireEvent.keyDown(controls.close, { key: "Escape" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledOnce();
    expect(feedback.success).not.toHaveBeenCalled();
  },
);

it.each(["registration", "recording"] as const)(
  "blocks every close path during %s scan upload and restores closing after completion",
  async (kind) => {
    const write = deferred<BillingWorkflowAttachment>();
    api.upload.mockReturnValueOnce(write.promise);
    const cancel = vi.fn();
    renderWorkflowForm(kind, cancel);
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error("缺少扫描件输入");
    const file = new File(["scan"], "待上传扫描件.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(api.upload).toHaveBeenCalledOnce());
    expectCloseBlocked(cancel);

    await act(async () => {
      write.resolve({
        ...savedScan(kind === "registration" ? "settlement" : "reimbursement"),
        id: "uploaded-scan",
        originalName: file.name,
      });
      await write.promise;
    });
    await screen.findByRole("link", { name: file.name });
    expect(screen.getByRole("button", { name: /取\s*消/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "关闭弹窗" }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(feedback.success).toHaveBeenCalledOnce();
    expect(api.advance).not.toHaveBeenCalled();
    expect(api.record).not.toHaveBeenCalled();
  },
);

it.each(["registration", "recording"] as const)(
  "allows manual funding numbers without candidates in mobile %s",
  async (kind) => {
    mockViewport(true);
    api.fundingError = true;
    renderWorkflowForm(kind, vi.fn());
    const trigger = screen.getByRole("button", { name: "经费本编号" });
    const original = trigger.textContent;
    fireEvent.click(trigger);
    const search = await screen.findByLabelText("搜索或输入经费本编号");
    expect(search).not.toHaveFocus();
    fireEvent.change(search, { target: { value: "WRONG" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(trigger.textContent).toBe(original);
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    const input = await screen.findByLabelText("搜索或输入经费本编号");
    const useInput = screen.getByRole("button", { name: "填入编号" });
    expect(useInput).toBeDisabled();
    fireEvent.change(input, { target: { value: "  MANUAL-FUND  " } });
    fireEvent.click(useInput);
    expect(trigger).toHaveTextContent("MANUAL-FUND");
    fireEvent.click(screen.getByRole("button", { name: "清除经费本编号" }));
    expect(trigger).toHaveTextContent("选择或输入经费本编号");
    expect(api.record).not.toHaveBeenCalled();
    expect(api.advance).not.toHaveBeenCalled();
  },
);

it("retries recording funding options in place without replacing edited reimbursement fields", async () => {
  api.fundingError = true;
  const cancel = vi.fn();
  const view = renderWorkflowForm("recording", cancel);
  fireEvent.change(screen.getByPlaceholderText("报销单号"), { target: { value: "KEEP-RECORDING" } });
  fireEvent.change(screen.getByPlaceholderText("金额（元）"), { target: { value: "39" } });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "MANUAL-FUND" } });
  api.refetchFunding.mockImplementationOnce(() => {
    api.fundingError = false;
    return Promise.resolve();
  });
  fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
  await waitFor(() => expect(api.refetchFunding).toHaveBeenCalledOnce());
  view.rerender(<WorkflowReimbursementRecordingModal target={target} onCancel={cancel} onRecorded={vi.fn()} />);
  expect(screen.queryByText("无法读取最新版实验申请汇总表；可手动填写经费本编号。")).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText("报销单号")).toHaveValue("KEEP-RECORDING");
  expect(screen.getByPlaceholderText("金额（元）")).toHaveValue("39.00");
  expect(screen.getByRole("combobox")).toHaveValue("MANUAL-FUND");
  expect(api.record).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it("opens the reimbursement number help from a focusable button and dismisses it with Escape", async () => {
  renderWorkflowForm("registration", vi.fn());
  const help = screen.getByRole("button", { name: "报销单号生成说明" });
  help.focus();
  expect(help).toHaveFocus();
  fireEvent.click(help);
  expect(help).toHaveAttribute("aria-expanded", "true");
  await screen.findByText("请按原单核对年份，并用实际月份和流水号替换星号。");
  fireEvent.keyDown(help, { key: "Escape" });
  expect(help).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByPlaceholderText("报销单号")).toHaveValue("BX-001");
});

it.each([
  { totalAmount: 0, reimbursementFormReturned: true },
  { totalAmount: 25.5, reimbursementFormReturned: false },
])("keeps funding reads disabled for unused fields ($totalAmount/$reimbursementFormReturned)", async (values) => {
  render(<WorkflowRegistrationModal target={{ ...target, ...values }} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  await screen.findByRole("button", { name: "保存登记" });
  expect(api.funding).toHaveBeenCalled();
  expect(api.funding.mock.calls.every(([, enabled]) => enabled === false)).toBe(true);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

it("loads on use, preserves hidden reimbursement drafts, and keeps amount validation", async () => {
  render(
    <WorkflowRegistrationModal
      target={{ ...target, reimbursementFormReturned: false }}
      onCancel={vi.fn()}
      onRegistered={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("switch", { name: "报销单" }));
  await waitFor(() => expect(api.funding).toHaveBeenLastCalledWith("workflow", true));
  fireEvent.change(screen.getByPlaceholderText("报销单号"), { target: { value: "KEEP-DRAFT" } });
  fireEvent.click(screen.getByRole("switch", { name: "报销单" }));
  await waitFor(() => expect(api.funding).toHaveBeenLastCalledWith("workflow", false));
  fireEvent.click(screen.getByRole("switch", { name: "报销单" }));
  expect(await screen.findByPlaceholderText("报销单号")).toHaveValue("KEEP-DRAFT");
  expect(screen.getByRole("combobox")).toHaveValue("FUND-1");
  fireEvent.change(screen.getByPlaceholderText("金额（元）"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "保存登记" }));
  await screen.findByText("请填写金额");
  expect(api.advance).not.toHaveBeenCalled();
});

it("disables retained inactive reads and gives a switched workflow its own draft", async () => {
  const registered = vi.fn();
  const renderModal = (active: boolean, item: BillingWorkflow | null) => (
    <DialogActivityContext.Provider value={active}>
      <WorkflowRegistrationModal target={item} onCancel={vi.fn()} onRegistered={registered} />
    </DialogActivityContext.Provider>
  );
  const view = render(renderModal(true, target));
  await waitFor(() => expect(api.funding).toHaveBeenLastCalledWith("workflow", true));
  view.rerender(renderModal(false, target));
  await waitFor(() => expect(api.funding).toHaveBeenLastCalledWith("workflow", false));
  const next = {
    ...target,
    id: "workflow-next",
    reimbursementForms: [{ formNo: "NEXT-DRAFT", amount: 25.5, fundingBookNo: "FUND-1" }],
  };
  view.rerender(renderModal(true, next));
  await waitFor(() => expect(api.funding).toHaveBeenLastCalledWith("workflow-next", true));
  expect(screen.getByPlaceholderText("报销单号")).toHaveValue("NEXT-DRAFT");
  view.rerender(renderModal(false, null));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

it("registers both feeding returns without scans even while the optional scan list loads", async () => {
  api.savedScans.mockReturnValue({ isFetching: true });
  api.advance.mockResolvedValueOnce({});
  const registered = vi.fn();
  render(
    <WorkflowRegistrationModal target={{ ...target, attachments: [] }} onCancel={vi.fn()} onRegistered={registered} />,
  );
  expect(await screen.findByText("饲养费结算单扫描件（选填）")).toBeVisible();
  expect(screen.getByText("报销单扫描件（选填）")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存登记" }));
  await waitFor(() => expect(registered).toHaveBeenCalledOnce());
  expect(api.upload).not.toHaveBeenCalled();
  expect(feedback.success).toHaveBeenCalledWith("结算单交回登记已保存", "2026-11 · 负责人甲");
  expect(api.advance).toHaveBeenCalledWith({
    workflowId: "workflow",
    toStatus: "statement_archived",
    registration: {
      requireReturnAttachments: false,
      reimbursementForms: target.reimbursementForms,
      signedStatementReturned: true,
      signedStatementNote: "签字件",
      reimbursementFormReturned: true,
      reimbursementFormNote: "报销备注",
    },
  });
});

it.each(["settlement", "reimbursement"] as const)(
  "keeps a previous %s scan without requiring its counterpart",
  async (kind) => {
    api.savedScans.mockReturnValue({ data: { items: [savedScan(kind)] } });
    api.advance.mockResolvedValueOnce({});
    render(<WorkflowRegistrationModal target={target} onCancel={vi.fn()} onRegistered={vi.fn()} />);
    expect(await screen.findByText(`${kind}.pdf`, { exact: true })).toBeVisible();
    const other = kind === "settlement" ? "reimbursement" : "settlement";
    expect(screen.queryByText(`${other}.pdf`, { exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存登记" }));
    await waitFor(() => expect(api.advance).toHaveBeenCalledOnce());
    expect(api.upload).not.toHaveBeenCalled();
  },
);

it("still requires the technical service settlement scan but not its reimbursement scan", async () => {
  const technical = { ...target, sourceType: "pi_merged_technical_service", attachments: [] };
  api.advance.mockResolvedValueOnce({});
  const view = render(<WorkflowRegistrationModal target={technical} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  expect(await screen.findByText("报销单扫描件（选填）")).toBeVisible();
  const save = screen.getByRole("button", { name: "保存登记" });
  fireEvent.click(save);
  await screen.findByText("请上传技术服务费结算单扫描件");
  expect(api.advance).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "关闭弹窗" })).toBeEnabled());
  api.savedScans.mockReturnValue({ data: { items: [savedScan("settlement")] } });
  view.rerender(<WorkflowRegistrationModal target={technical} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  await waitFor(() => expect(screen.getByText("settlement.pdf", { exact: true })).toBeVisible());
  await waitFor(() => expect(save).not.toHaveClass(/ant-btn-loading/));
  fireEvent.click(save);
  await waitFor(() =>
    expect(api.advance).toHaveBeenCalledWith(
      expect.objectContaining({
        registration: expect.objectContaining({ requireReturnAttachments: true, reimbursementFormReturned: true }),
      }),
    ),
  );
});

it("does not save or report success before unknown funding book confirmation", async () => {
  api.known = false;
  api.advance.mockResolvedValueOnce({});
  render(<WorkflowRegistrationModal target={target} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "保存登记" }));
  await screen.findByText("确认经费本信息");
  expect(api.advance).not.toHaveBeenCalled();
  expect(feedback.success).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: /保存登记/ })).not.toHaveClass(/ant-btn-loading/));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await waitFor(() => expect(feedback.success).toHaveBeenCalledOnce());
  expect(api.advance).toHaveBeenCalledOnce();
});

it("reports a scan upload independently of registration", async () => {
  api.upload.mockResolvedValueOnce({ originalName: "签字扫描件.pdf" });
  render(<WorkflowRegistrationModal target={target} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  const input = document.querySelector('input[type="file"]');
  if (!input) throw new Error("缺少扫描件输入");
  const file = new File(["signed"], "签字扫描件.pdf", { type: "application/pdf" });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(feedback.success).toHaveBeenCalledWith("结算单扫描件已上传", file.name));
  expect(api.upload).toHaveBeenCalledWith(
    "workflow",
    "settlement",
    file,
    "负责人甲课题组-实验动物饲养费核算汇总表-2026年11月.pdf",
  );
  expect(api.advance).not.toHaveBeenCalled();
});

it("validates a dropped batch before replacing the saved scan and ignores drops while busy", async () => {
  const write = deferred<BillingWorkflowAttachment>();
  api.upload.mockReturnValueOnce(write.promise);
  renderWorkflowForm("registration", vi.fn());
  const button = screen.getByRole("button", { name: "上传报销单扫描件" });
  function drop(...files: File[]) {
    expect(fireEvent.drop(button, { dataTransfer: { files } })).toBe(false);
  }
  const file = new File(["receipt"], "报销单.pdf", { type: "application/pdf" });
  expect(fireEvent.dragOver(button)).toBe(false);
  drop(new File([], "empty.pdf"));
  expect(await screen.findByText(/请选择非空的 PDF/)).toBeVisible();
  drop(file, new File(["other"], "other.txt"));
  expect(await screen.findByText(/每次只能上传一个扫描件/)).toBeVisible();
  drop(new File(["bad"], "bad.txt"));
  expect(await screen.findByText(/请选择非空的 PDF/)).toBeVisible();
  expect(screen.getByText("reimbursement.pdf")).toBeVisible();
  expect(api.upload).not.toHaveBeenCalled();

  drop(file);
  await waitFor(() => expect(button).toBeDisabled());
  expect(screen.queryByText(/请选择非空的 PDF/)).not.toBeInTheDocument();
  drop(new File(["next"], "next.png"));
  expect(api.upload).toHaveBeenCalledExactlyOnceWith(
    "workflow",
    "reimbursement",
    file,
    expect.stringContaining("日常报销单"),
  );
  await act(async () => {
    write.resolve({ ...savedScan("reimbursement"), originalName: file.name });
    await write.promise;
  });
  expect(await screen.findByRole("link", { name: file.name })).toBeInTheDocument();
  expect(api.advance).not.toHaveBeenCalled();
});

it("reports reimbursement recording after the write and preserves the form payload", async () => {
  api.record.mockResolvedValueOnce({});
  const recorded = vi.fn();
  render(<WorkflowReimbursementRecordingModal target={target} onCancel={vi.fn()} onRecorded={recorded} />);
  fireEvent.change(screen.getByPlaceholderText("报销单号"), { target: { value: "BX-NEW" } });
  fireEvent.change(screen.getByPlaceholderText("金额（元）"), { target: { value: "25.5" } });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "FUND-1" } });
  fireEvent.click(screen.getByRole("button", { name: "保存补录" }));
  await waitFor(() => expect(recorded).toHaveBeenCalledOnce());
  expect(api.record).toHaveBeenCalledWith("workflow", [{ formNo: "BX-NEW", amount: 25.5, fundingBookNo: "FUND-1" }]);
  expect(feedback.success).toHaveBeenCalledWith("报销单补录已保存", "2026-11 · 负责人甲");
});

it("keeps a revoke failure in the modal, then emits success only for the successful retry", async () => {
  api.advance.mockRejectedValueOnce(new Error("流程版本已变化")).mockResolvedValueOnce({});
  const close = vi.fn();
  render(<WorkflowRevokeModal target={{ workflow: target, toStatus: "statement_generated" }} onCancel={close} />);
  fireEvent.change(screen.getByPlaceholderText("请填写撤回原因"), { target: { value: "重核金额" } });
  fireEvent.click(screen.getByRole("button", { name: /确认撤回/ }));
  await screen.findByText("流程版本已变化");
  expect(close).not.toHaveBeenCalled();
  expect(feedback.success).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /确认撤回/ }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(feedback.success).toHaveBeenCalledWith("结算流程已撤回", "2026-11 · 负责人甲");
  expect(api.advance).toHaveBeenLastCalledWith({
    workflowId: "workflow",
    toStatus: "statement_generated",
    note: "重核金额",
  });
});

it("blocks all revoke close paths while saving and preserves its reason on failure", async () => {
  const pending = deferred<unknown>();
  api.advance.mockReturnValueOnce(pending.promise);
  const cancel = vi.fn();
  render(<WorkflowRevokeModal target={{ workflow: target, toStatus: "statement_generated" }} onCancel={cancel} />);
  fireEvent.change(screen.getByPlaceholderText("请填写撤回原因"), { target: { value: "需要重新核对" } });
  fireEvent.click(screen.getByRole("button", { name: /确认撤回/ }));
  expectCloseBlocked(cancel);
  await act(async () => {
    pending.reject(new Error("临时失败"));
    await pending.promise.catch(() => {});
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("临时失败");
  expect(screen.getByPlaceholderText("请填写撤回原因")).toHaveValue("需要重新核对");
  expect(screen.getByRole("button", { name: /取\s*消/ })).toBeEnabled();
  expect(cancel).not.toHaveBeenCalled();
});

it("retries the failed scan without opening the file picker or repeating registration", async () => {
  api.upload
    .mockRejectedValueOnce(new Error("上传连接中断"))
    .mockResolvedValueOnce({ id: "scan", originalName: "重试扫描件.pdf" });
  renderWorkflowForm("registration", vi.fn());
  const file = new File(["scan"], "重试扫描件.pdf", { type: "application/pdf" });
  const dropTarget = screen.getByRole("button", { name: "上传饲养费结算单扫描件" });
  fireEvent.drop(dropTarget, { dataTransfer: { files: [file] } });
  const retry = await screen.findByRole("button", { name: "重试上传" });
  expect(api.upload).toHaveBeenCalledOnce();
  fireEvent.click(retry);
  await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
  expect(api.upload.mock.calls[1]).toEqual([
    "workflow",
    "settlement",
    file,
    "负责人甲课题组-实验动物饲养费核算汇总表-2026年11月.pdf",
  ]);
  expect(api.advance).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("button", { name: "重试上传" })).not.toBeInTheDocument());
});

it("focuses the first invalid Ant field after validation releases the submission lock", async () => {
  renderWorkflowForm("recording", vi.fn());
  fireEvent.change(screen.getByPlaceholderText("报销单号"), { target: { value: "BXD1001202611000256" } });
  const amount = screen.getByPlaceholderText("金额（元）");
  fireEvent.click(screen.getByRole("button", { name: "保存补录" }));
  await screen.findByText("请填写金额");
  await waitFor(() => expect(amount).toHaveFocus());
  expect(amount).toBeEnabled();
  expect(api.record).not.toHaveBeenCalled();
});

it.each([
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/136.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Mobile/15E148",
  "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_7 like Mac OS X) Mobile/15E148",
  "Mozilla/5.0 (Linux; Android 14; Tablet) Chrome/136.0.0.0 Safari/537.36",
])("keeps only the original file and drag controls on narrow touch devices without a phone UA (%s)", (userAgent) => {
  mockViewport(true);
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5 });
  const { container } = renderWorkflowForm("recording", vi.fn());
  expect(screen.getByText("或拖拽单个文件到这里")).toBeVisible();
  expect(screen.queryByText("拍照上传")).not.toBeInTheDocument();
  expect(container.querySelector("input[capture]")).toBeNull();
});

function mobileFilePicker(scope: HTMLElement) {
  const inputs = scope.querySelectorAll<HTMLInputElement>('input[type="file"]');
  expect(inputs).toHaveLength(1);
  const input = inputs[0];
  expect(input).not.toHaveAttribute("capture");
  expect(input.multiple).toBe(true);
  return input;
}

function mobileScanInputs(kind: "registration" | "recording") {
  mockViewport(true);
  const userAgent = kind === "registration" ? "Mozilla/5.0 (Linux; Android 14) Mobile" : "Mozilla/5.0 (iPhone) Mobile";
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5 });
  const revoke = vi.fn();
  let nextUrl = 0;
  const create = vi.fn(() => `blob:local-photo-${++nextUrl}`);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  renderWorkflowForm(kind, vi.fn());
  const labels = kind === "registration" ? ["饲养费结算单扫描件", "报销单扫描件"] : ["报销单扫描件"];
  for (const label of labels) {
    const field = screen.getByRole("group", { name: label });
    expect(within(field).getAllByRole("button", { name: /^上传/ })).toHaveLength(1);
    expect(within(field).getByRole("button", { name: `上传${label}` })).toHaveTextContent("上传扫描件");
    const picker = mobileFilePicker(field);
    expect(picker.accept).toContain("application/pdf");
    expect(picker.accept).toContain("image/jpeg");
  }
  const group = screen.getByRole("group", { name: "报销单扫描件" });
  return { group, picker: () => mobileFilePicker(group), create, revoke };
}

it.each(["registration", "recording"] as const)("keeps the selected scan after a failed delete in %s", async (kind) => {
  const first = savedScan("reimbursement");
  const second = { ...first, id: "second" };
  api.savedScans.mockReturnValue({ data: { items: [first, second], workflowStatus: "statement_sent" } });
  api.remove.mockRejectedValueOnce(new Error("删除失败，请重试")).mockResolvedValueOnce({});
  const { group } = mobileScanInputs(kind);
  const select = () => fireEvent.click(within(group).getByRole("button", { name: /删除.*第 2 份/ }));
  const confirm = () => fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
  select();
  expect(api.remove).not.toHaveBeenCalled();
  confirm();
  expect(await screen.findByText("删除失败，请重试")).toBeVisible();
  expect(within(group).getAllByRole("link")).toHaveLength(2);
  await waitFor(() => expect(screen.queryByRole("button", { name: "确认删除" })).not.toBeInTheDocument());
  select();
  confirm();
  await waitFor(() => expect(within(group).getAllByRole("link")).toHaveLength(1));
  expect(within(group).getByRole("link")).toHaveAttribute(
    "href",
    "/api/billing-workflows/attachments/scan-reimbursement",
  );
  expect(api.remove.mock.calls).toEqual([
    ["workflow", "second"],
    ["workflow", "second"],
  ]);
  expect(feedback.success).toHaveBeenCalledWith("扫描件已删除", first.originalName);
  expect(api.record).not.toHaveBeenCalled();
  expect(api.advance).not.toHaveBeenCalled();
});

it("respects the locked status returned by the scan list even when the form opened before locking", () => {
  api.savedScans.mockReturnValue({ data: { items: target.attachments, workflowStatus: "statement_locked" } });
  renderWorkflowForm("recording", vi.fn());
  const group = within(screen.getByRole("group", { name: "报销单扫描件" }));
  expect(group.getByText("已锁定，扫描件仅供查看。")).toBeVisible();
  expect(group.getByRole("link")).toHaveTextContent("reimbursement.pdf");
  expect(group.queryByRole("button")).not.toBeInTheDocument();
});

it("requires a replacement before deleting the only registered technical service settlement", () => {
  const technical = { ...target, sourceType: "pi_merged_technical_service", workflowStatus: "statement_archived" };
  render(<WorkflowRegistrationModal target={technical} onCancel={vi.fn()} onRegistered={vi.fn()} />);
  const group = within(screen.getByRole("group", { name: "技术服务费结算单扫描件" }));
  expect(group.getByText(/请先上传新扫描件/)).toBeVisible();
  expect(group.queryByRole("button", { name: /^删除/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "删除reimbursement.pdf" })).toBeEnabled();
});

it("keeps the ordered mobile receipt pages on upload failure and retries the same batch", async () => {
  const { group, picker, create, revoke } = mobileScanInputs("registration");
  const front = new File(["front"], "front.jpg", { type: "image/jpeg" });
  const back = new File(["back"], "back.heic", { type: "image/heic" });
  const extra = new File(["extra"], "extra.png", { type: "image/png" });
  api.upload.mockRejectedValueOnce(new Error("连接断开")).mockResolvedValueOnce({
    ...savedScan("reimbursement"),
    originalName: "手机报销.pdf",
  });
  fireEvent.change(picker(), { target: { files: [back] } });
  const preview = await within(group).findByRole("dialog");
  expect(within(preview).getByRole("button", { name: "添加下一页" })).toBeEnabled();
  expect(mobileFilePicker(preview)).toHaveAttribute("accept", "image/*");
  fireEvent.change(mobileFilePicker(preview), { target: { files: [] } });
  expect(screen.getByText("back.heic")).toBeVisible();
  expect(screen.getByText("第 1 / 1 页")).toBeVisible();
  fireEvent.change(mobileFilePicker(preview), { target: { files: [extra, front] } });
  expect(await screen.findByText("第 2 / 3 页")).toBeVisible();
  fireEvent.click(screen.getByText("上一页"));
  expect(screen.getByText("back.heic")).toBeVisible();
  fireEvent.click(screen.getByText("下一页"));
  expect(screen.getByText("extra.png")).toBeVisible();
  fireEvent.click(screen.getByText("移除"));
  fireEvent.click(screen.getByText("前移"));
  expect(screen.getByText("front.jpg")).toBeVisible();
  expect(api.upload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("合并上传（2 页）"));
  const retry = await screen.findByText("重试上传");
  expect(screen.getByText("第 1 / 2 页")).toBeVisible();
  fireEvent.click(retry);
  expect(await screen.findByText("手机报销.pdf")).toBeVisible();
  expect(api.upload).toHaveBeenCalledTimes(2);
  for (const args of api.upload.mock.calls) {
    expect(args).toEqual([
      "workflow",
      "reimbursement",
      [front, back],
      "负责人甲课题组-日常报销单-2026年11月-25.50元.jpg",
    ]);
  }
  expect(api.advance).not.toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledTimes(create.mock.calls.length);
}, 12000);

it("does not send invalid mobile batches or canceled photos when supplementing a claim", async () => {
  const { picker } = mobileScanInputs("recording");
  const photo = new File(["front"], "front.jpg", { type: "image/jpeg" });
  const pdf = new File(["pdf"], "doc.pdf", { type: "application/pdf" });
  fireEvent.change(picker(), { target: { files: [photo, pdf] } });
  expect(await screen.findByText(/PDF 请单独选择/)).toBeVisible();
  fireEvent.change(picker(), { target: { files: Array.from({ length: 21 }, (_, i) => new File(["p"], i + ".jpg")) } });
  expect(await screen.findByText("最多合并 20 张照片。")).toBeVisible();
  const large = new File(["image"], "large.jpg");
  Object.defineProperty(large, "size", { value: 30 * 1024 * 1024 });
  fireEvent.change(picker(), { target: { files: [large, photo] } });
  expect(await screen.findByText(/文件合计超过/)).toBeVisible();
  fireEvent.change(picker(), { target: { files: [new File(["front"], "front", { type: "image/jpeg" })] } });
  expect(await screen.findByText("front.jpg")).toBeVisible();
  const controls = screen.getAllByLabelText("关闭弹窗");
  fireEvent.click(controls[controls.length - 1]);
  expect(screen.queryByText("front.jpg")).not.toBeInTheDocument();
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.record).not.toHaveBeenCalled();
});

it("confirms a single mobile PDF without offering additional photo pages", async () => {
  const { picker, create } = mobileScanInputs("recording");
  const pdf = new File(["receipt"], "报销.pdf", { type: "application/pdf" });
  api.upload.mockResolvedValueOnce({ ...savedScan("reimbursement"), originalName: pdf.name });
  fireEvent.change(picker(), { target: { files: [pdf] } });
  const confirm = await screen.findByRole("button", { name: "确认上传" });
  expect(screen.queryByRole("button", { name: "添加下一页" })).not.toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
  expect(api.upload).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByRole("link", { name: pdf.name })).toBeVisible();
  expect(api.upload).toHaveBeenCalledExactlyOnceWith("workflow", "reimbursement", pdf);
  expect(api.record).not.toHaveBeenCalled();
});
