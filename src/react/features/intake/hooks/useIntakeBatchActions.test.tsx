import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createIntakeDraft } from "../../../../domain/intake";
import { ApiError } from "../../../api/client";
import { useIntakeBatchActions } from "./useIntakeBatchActions";
import { useIntakeSelection } from "./useIntakeSelection";

const mocks = vi.hoisted(() => ({
  markPrinted: vi.fn(),
  receive: vi.fn(),
  revert: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../../../api/intake", () => ({
  useMarkIntakeBatchesPrinted: () => ({ mutateAsync: mocks.markPrinted }),
  useConfirmIntakeBatchesReceipt: () => ({ mutateAsync: mocks.receive }),
  useRevertIntakeBatchStatus: () => ({ mutateAsync: mocks.revert }),
  useDeleteIntakeBatch: () => ({}),
}));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => mocks }));

const batch = {
  ...createIntakeDraft("测试"),
  id: "a",
  batchNo: "A",
  quantity: 20,
  finalCardCount: 4,
  updatedAt: "v1",
  status: "printed" as const,
};
const partial = {
  ...batch,
  receivedQuantity: 7,
  remainingQuantity: 13,
  remainingCardCount: 3,
  status: "pending_print" as const,
  updatedAt: "v2",
};
function useActions() {
  const selection = useIntakeSelection();
  const actions = useIntakeBatchActions(selection, mocks.refresh);
  return { actions, selection };
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("marks only printable versions and reports the number actually returned", async () => {
  const { result } = renderHook(useActions);
  const other = { ...partial, id: "b", updatedAt: "v3" };
  const printed = { ...partial, status: "printed" as const, updatedAt: "v4" };
  act(() => result.current.selection.toggle(partial, true));
  mocks.markPrinted.mockResolvedValueOnce({ items: [printed] });
  await act(() => result.current.actions.markPrinted([partial, other, { ...batch, id: "c" }]));
  expect(mocks.markPrinted).toHaveBeenCalledExactlyOnceWith({
    ids: ["a", "b"],
    expectedVersions: { a: "v2", b: "v3" },
  });
  expect(result.current.selection.selectedItems[0]).toMatchObject({
    status: "printed",
    remainingQuantity: 13,
    remainingCardCount: 3,
    updatedAt: "v4",
  });
  expect(mocks.warning).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/标记 1 个.*2 个批次未标记/));
});

it("keeps the selected version and distinguishes a partial receipt from a completed batch", async () => {
  const { result } = renderHook(useActions);
  const dates = { a: "2026-12-01" };
  const arrivals = { a: { actualQuantity: 7 } };
  act(() => result.current.actions.beginReceive([batch]));
  mocks.receive.mockResolvedValueOnce({ batches: [partial] });
  await act(() => result.current.actions.receive(dates, arrivals));
  expect(mocks.receive).toHaveBeenCalledExactlyOnceWith({
    ids: ["a"],
    expectedVersions: { a: "v1" },
    actualReceiptDates: dates,
    arrivals,
  });
  expect(mocks.success).toHaveBeenCalledWith("已记录本次到货", expect.stringContaining("1 个批次部分接收"));
  expect(mocks.success.mock.calls[0][1]).not.toContain("收齐");
});

it("retains history after a version conflict and only closes after a successful undo", async () => {
  const { result } = renderHook(useActions);
  act(() => {
    result.current.selection.toggle(partial, true);
    result.current.actions.setReceiptHistory(partial);
  });
  mocks.revert.mockRejectedValueOnce(new ApiError("版本过期", 409, {}));
  await act(async () => {
    await expect(result.current.actions.revertLatestReceipt()).rejects.toThrow("版本过期");
  });
  expect(mocks.revert).toHaveBeenCalledExactlyOnceWith({ action: "receipt", items: [partial] });
  expect(result.current.actions.receiptHistory).toBe(partial);
  expect(result.current.selection.selectedItems).toHaveLength(0);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.success).not.toHaveBeenCalled();
  const refreshed = { ...partial, updatedAt: "v3" };
  act(() => result.current.actions.setReceiptHistory(refreshed));
  mocks.revert.mockResolvedValueOnce({ items: [{ ...batch, receivedQuantity: 0, remainingQuantity: 20 }] });
  await act(() => result.current.actions.revertLatestReceipt());
  expect(mocks.revert).toHaveBeenLastCalledWith({ action: "receipt", items: [refreshed] });
  expect(result.current.actions.receiptHistory).toBeNull();
  expect(mocks.success).toHaveBeenCalledWith("已撤回最近一次接收", expect.stringContaining("20 只"));
});
