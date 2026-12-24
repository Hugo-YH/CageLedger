import { cleanup, fireEvent, render as renderDialog, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createIntakeDraft } from "../../../../domain/intake";
import { IntakeReceiptConfirmDialog } from "./IntakeReceiptConfirmDialog";
import { IntakeReceiptHistoryDialog } from "./IntakeReceiptHistoryDialog";

const { readDetail } = vi.hoisted(() => ({ readDetail: vi.fn() }));
function render(dialog: ReactElement) {
  return renderDialog(dialog, {
    wrapper: ({ children }) => <ConfigProvider theme={{ token: { motion: false } }}>{children}</ConfigProvider>,
  });
}
vi.mock("../../../api/intake", () => ({ useIntakeBatchDetail: readDetail }));

const originalScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  if (originalScrollTo) Object.defineProperty(Element.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(Element.prototype, "scrollTo");
  vi.unstubAllGlobals();
});

const batch = {
  ...createIntakeDraft("测试"),
  batchNo: "A",
  id: "a",
  quantity: 20,
  finalCardCount: 4,
  suggestedAnimalsPerCage: 5,
  status: "printed" as const,
  intakeDate: "2026-12-01",
  updatedAt: "v1",
};
const later = { ...batch, receivedQuantity: 7, remainingQuantity: 13, remainingCardCount: 3 };
const props = { items: [batch], pending: false, error: "", blocked: false, onClose: vi.fn() };

it("validates actual quantity, previews the next issue and retains the draft after a failure", async () => {
  const onConfirm = vi.fn();
  const view = render(<IntakeReceiptConfirmDialog {...props} onConfirm={onConfirm} />);
  const actual = screen.getByLabelText("A 本次实收只数");
  const confirm = screen.getByRole("button", { name: "确认已接收" });
  expect(actual).toHaveValue("20");
  expect(screen.queryByLabelText(/用卡张数/)).toBeNull();
  for (const value of ["", "0", "-1", "1.2", "21", "1e1"]) {
    fireEvent.change(actual, { target: { value } });
    expect(confirm).toBeDisabled();
  }
  fireEvent.change(actual, { target: { value: "7" } });
  await waitFor(() => expect(screen.getByText(/还剩 13 只.*打印 3 张新码笼卡.*弃用本轮未用的纸卡/)).toBeVisible());
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ a: batch.intakeDate }, { a: { actualQuantity: 7 } });
  view.rerender(<IntakeReceiptConfirmDialog {...props} onConfirm={onConfirm} error="连接中断" />);
  await waitFor(() => expect(screen.getByText("连接中断")).toBeVisible());
  expect(actual).toHaveValue("7");
});

it("keeps default whole receipts, direct sampling and legacy incomplete batches date-only", () => {
  const onConfirm = vi.fn();
  const items = [
    batch,
    { ...batch, id: "b", batchNo: "B", intakePurpose: "direct_sampling" as const, status: "pending_receipt" as const },
    { ...batch, id: "c", batchNo: "C", confirmedCardCount: 2 },
    { ...batch, id: "d", batchNo: "D", quantity: null },
    { ...batch, id: "e", batchNo: "E", finalCardCount: 0 },
  ];
  render(<IntakeReceiptConfirmDialog {...props} items={items} onConfirm={onConfirm} />);
  expect(screen.getAllByLabelText(/本次实收只数/)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "确认已接收" }));
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(Object.fromEntries(items.map((row) => [row.id, row.intakeDate])));
});

it("sends only quantities for continuing and partial arrivals in a mixed selection", () => {
  const onConfirm = vi.fn();
  const items = [later, { ...batch, id: "b", batchNo: "B" }, { ...batch, id: "c", batchNo: "C" }];
  render(<IntakeReceiptConfirmDialog {...props} items={items} onConfirm={onConfirm} />);
  expect(screen.getByLabelText("A 本次实收只数")).toHaveValue("13");
  fireEvent.change(screen.getByLabelText("B 本次实收只数"), { target: { value: "6" } });
  fireEvent.click(screen.getByRole("button", { name: "确认已接收" }));
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
    { a: batch.intakeDate, b: batch.intakeDate, c: batch.intakeDate },
    { a: { actualQuantity: 13 }, b: { actualQuantity: 6 } },
  );
});

it("distinguishes two receipts on the same date and confirms undo of the latest entry only", async () => {
  const onRevert = vi.fn();
  const receipts = [
    { actualReceiptDate: batch.intakeDate, id: "one", actualQuantity: 3, confirmedBy: "甲" },
    { actualReceiptDate: batch.intakeDate, id: "two", actualQuantity: 4, confirmedBy: "乙" },
  ];
  readDetail.mockReturnValue({ data: { item: { ...later, receipts } } });
  render(<IntakeReceiptHistoryDialog item={later} pending={false} onClose={vi.fn()} onRevert={onRevert} />);
  expect(readDetail).toHaveBeenCalledWith("a");
  await waitFor(() => expect(screen.getByText("第 1 次 · 2026-12-01")).toBeVisible());
  await waitFor(() => expect(screen.getByText("第 2 次 · 2026-12-01")).toBeVisible());
  expect(screen.getByText("实收 4 只 · 确认人 乙")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "撤回最近一次" }));
  await waitFor(() => expect(screen.getByText(/实收的 4 只.*请现场弃用/)).toBeVisible());
  expect(onRevert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认撤回" }));
  await waitFor(() => expect(onRevert).toHaveBeenCalledOnce());
});

it("blocks undo if the batch changed after opening the list", async () => {
  readDetail.mockReturnValue({ data: { item: { ...later, updatedAt: "v2" } } });
  render(<IntakeReceiptHistoryDialog item={later} pending={false} onClose={vi.fn()} onRevert={vi.fn()} />);
  expect(screen.getByRole("button", { name: "撤回最近一次" })).toBeDisabled();
  await waitFor(() => expect(screen.getByText(/批次已更新/)).toBeVisible());
});
