import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createIntakeDraft } from "../../../../domain/intake";
import type { IntakeBatchListItem } from "../../../api/contracts";
import { listAllIntakeBatchSummaries } from "../../../api/intake";
import { useSelectionScope } from "../../../hooks/useSelectionScope";
import { useIntakeSelection } from "./useIntakeSelection";
import { intakeBatchSummary } from "../intakeBatchSummary";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("antd", () => ({ App: { useApp: () => ({ message: { info } }) } }));
vi.mock("../../../api/intake", () => ({ listAllIntakeBatchSummaries: vi.fn() }));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => ({ message: { info } }) }));
const items = ["a", "b"].map((id) => intakeBatchSummary({ ...createIntakeDraft("测试"), id }));
const params = { limit: 10, offset: 0 };
type ConfirmedRead = { data: Parameters<typeof useIntakeSelection>[1] };
const initialProps: ConfirmedRead = { data: { items, page: { total: items.length, offset: 0 } } };

function useConfirmedSelection({ data }: ConfirmedRead) {
  return useIntakeSelection(params, data);
}

function deferredList() {
  let resolve!: (items: IntakeBatchListItem[]) => void;
  const promise = new Promise<IntakeBatchListItem[]>((fulfill) => {
    resolve = fulfill;
  });
  vi.mocked(listAllIntakeBatchSummaries).mockReturnValueOnce(promise);
  return { resolve };
}

function useScopedSelection({ filter }: { filter: string; page: number; pageSize: number; sort: string }) {
  const selection = useIntakeSelection();
  useSelectionScope(filter, selection.clear, selection.selectedItems.length > 0 || selection.selectingAll);
  return selection;
}

describe("intake selection", () => {
  it("projects complete write responses on every selection entry without losing action or quarantine fields", async () => {
    const full = {
      ...createIntakeDraft("测试"),
      id: "full",
      receivedQuantity: 6,
      remainingQuantity: 4,
      suggestedAnimalsPerCage: 3,
      rawMessage: "large original",
      updatedAt: "v1",
      cards: [{ id: "card", index: 1, label: "1", qrId: "Q001", suggestedQuantity: "5" }],
      recognition: { extractedText: "large evidence", fieldSources: {}, warnings: [] },
      quarantineStatus: "检疫中" as const,
      quarantineBatches: [{ id: "quarantine", name: "检疫批", completedAt: "" }],
      batchNumberInfo: { status: "parsed" as const, iacuc: "Z1", approvalDate: "2026-10-01", sequence: "01" },
    };
    const before = structuredClone(full);
    const { result } = renderHook(useIntakeSelection);
    act(() => result.current.toggle(full, true));
    const assertSummary = () => {
      const selected = result.current.selectedItems[0];
      expect(selected).toMatchObject({
        id: "full",
        receivedQuantity: 6,
        remainingQuantity: 4,
        suggestedAnimalsPerCage: 3,
        updatedAt: expect.any(String),
        quarantineStatus: "检疫中",
        quarantineBatches: full.quarantineBatches,
        batchNumberInfo: full.batchNumberInfo,
      });
      for (const key of ["cards", "rawMessage", "recognition", "receipts"]) expect(selected).not.toHaveProperty(key);
    };
    assertSummary();
    act(() => result.current.update([{ ...full, updatedAt: "v2", status: "received" }]));
    assertSummary();
    expect(result.current.selectedItems[0]).toMatchObject({ updatedAt: "v2", status: "received" });
    act(() => result.current.clear());
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce([full]);
    await act(() => result.current.toggleAll(params));
    assertSummary();
    expect(full).toEqual(before);
  });
  it("keeps selection while reflecting saved purpose and receipt status", () => {
    const { result } = renderHook(useIntakeSelection);
    act(() => {
      result.current.toggle(items[0], true);
      result.current.toggle(items[1], true);
    });
    const updated = { ...items[0], intakePurpose: "direct_sampling" as const, status: "received" as const };
    act(() => result.current.update([updated, { ...items[1], id: "not-selected" }]));
    expect(result.current.selectedItems).toEqual([updated, items[1]]);
  });
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("preserves completed selection across page, size and sort changes and clears effective filters", () => {
    const props = { filter: "all", page: 1, pageSize: 10, sort: "intakeDate" };
    const { result, rerender } = renderHook(useScopedSelection, { initialProps: props });
    act(() => result.current.toggle(items[0], true));
    rerender({ ...props, page: 2, pageSize: 50, sort: "batchNo" });
    expect(result.current.selectedItems).toEqual([items[0]]);
    expect(info).not.toHaveBeenCalled();
    rerender({ ...props, filter: "printed" });
    expect(result.current.selectedItems).toEqual([]);
    expect(info).toHaveBeenCalledOnce();
  });

  it("cancels a pending all-results read and rejects its late response after scope changes", async () => {
    const deferred = deferredList();
    const props = { filter: "all", page: 1, pageSize: 10, sort: "intakeDate" };
    const { result, rerender } = renderHook(useScopedSelection, { initialProps: props });
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllIntakeBatchSummaries).mock.calls[0][1];
    rerender({ ...props, filter: "printed" });
    expect(signal?.aborted).toBe(true);
    expect(result.current.selectingAll).toBe(false);
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selectedItems).toEqual([]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("does not overwrite manual selection with a pending all-results response", async () => {
    const deferred = deferredList();
    const { result } = renderHook(useIntakeSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    act(() => result.current.toggle(items[0], true));
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selectedItems).toEqual([items[0]]);
  });

  it("adds only missing page rows, preserves selected versions and clears just the current page", async () => {
    const { result } = renderHook(useIntakeSelection);
    act(() => result.current.toggle(items[0], true));
    const page = [
      { ...items[0], updatedAt: "newer" },
      { ...items[1], rawMessage: "large original" },
    ];
    act(() => result.current.togglePage(page, true));
    expect(result.current.selectedItems).toEqual(items);
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(items);
    await act(() => result.current.toggleAll(params));
    act(() => result.current.togglePage([items[1]], false));
    expect(result.current.selectedItems).toEqual([items[0]]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("deselects the edited row even when the room-filtered result spans multiple pages", async () => {
    const filtered = { ...params, columnFilters: { roomName: ["A"] } };
    const rows = items.map((item) => ({ ...item, roomName: "A", updatedAt: "v1" }));
    const page = { page: { total: rows.length, offset: 0 }, items: [rows[0]] };
    const { result } = renderHook(() => useIntakeSelection(filtered, page));
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(rows);
    await act(() => result.current.toggleAll(filtered));
    act(() => result.current.deselectEdited([{ ...rows[0], roomName: "B", updatedAt: "v2" }]));
    expect(result.current.selectedItems).toEqual([rows[1]]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("preserves selection during loading and paging, then prunes missing rows only from a confirmed complete list", async () => {
    const { result, rerender } = renderHook(useConfirmedSelection, { initialProps });
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(items);
    await act(() => result.current.toggleAll(params));
    rerender({ data: undefined });
    expect(result.current.selectedItems).toEqual(items);
    expect(result.current.allFilteredSelected).toBe(true);
    rerender({ data: { page: { offset: 1, total: 2 }, items: [items[1]] } });
    expect(result.current.selectedItems).toEqual(items);
    expect(result.current.allFilteredSelected).toBe(true);
    rerender({ data: { page: { offset: 1, total: 2 }, items: [{ ...items[0], id: "other" }] } });
    expect(result.current.selectedItems).toEqual(items);
    expect(result.current.allFilteredSelected).toBe(false);
    rerender(initialProps);
    expect(result.current.allFilteredSelected).toBe(false);
    rerender({ data: { page: { offset: 0, total: 1 }, items: [{ ...items[1], updatedAt: "v2" }] } });
    expect(result.current.selectedItems).toEqual([items[1]]);
    rerender({ data: { page: { offset: 0, total: 0 }, items: [] } });
    expect(result.current.selectedItems).toEqual([]);
  });

  it("does not restore select-all when a new page arrives before the old read completes", async () => {
    const deferred = deferredList();
    const { result, rerender } = renderHook(useConfirmedSelection, { initialProps });
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    rerender({ data: { page: { offset: 0, total: 1 }, items: [items[1]] } });
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selectedItems).toEqual([]);
    expect(result.current.allFilteredSelected).toBe(false);
    expect(result.current.error).toContain("重试");
  });

  it.each([
    { scenario: "duplicates", response: [items[0], items[0]] },
    { scenario: "missing records", response: [items[0]] },
    { scenario: "extra records", response: [...items, { ...items[0], id: "c" }] },
    { scenario: "a replaced page row", response: [items[0], { ...items[1], id: "c" }] },
  ])("clears selection and requests a refresh when all-results returns $scenario", async ({ response }) => {
    const refresh = vi.fn();
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(response);
    const { result } = renderHook(() => useIntakeSelection(params, { page: { total: items.length }, items }));
    act(() => result.current.toggle(items[1], true));
    await act(() => result.current.toggleAll(params, refresh));
    expect(result.current.selectedItems).toEqual([]);
    expect(result.current.allFilteredSelected).toBe(false);
    expect(result.current.selectingAll).toBe(false);
    expect(result.current.error).toContain("重试");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("removes only printed rows excluded by the status filter and withdraws the all-results mark", async () => {
    const pending = { ...params, status: "pending" as const, columnFilters: { status: ["pending_print"] } };
    const rows = items.map((item) => ({ ...item, status: "pending_print" as const }));
    const { result } = renderHook(() =>
      useIntakeSelection(pending, { page: { total: rows.length }, items: [rows[0]] }),
    );
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(rows);
    await act(() => result.current.toggleAll(pending));
    expect(result.current.allFilteredSelected).toBe(true);
    act(() => result.current.update([{ ...rows[0], status: "printed" }]));
    expect(result.current.selectedItems).toEqual([rows[1]]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("can clear all-results progress and retry after a failure", async () => {
    vi.mocked(listAllIntakeBatchSummaries).mockRejectedValueOnce(new Error("读取失败"));
    const { result } = renderHook(useIntakeSelection);
    await act(async () => {
      await result.current.toggleAll(params);
    });
    expect(result.current.error).toBe("读取失败");
    vi.mocked(listAllIntakeBatchSummaries).mockResolvedValueOnce(items);
    await act(async () => {
      await result.current.toggleAll(params);
    });
    expect(result.current.selectedItems).toEqual(items);
    expect(result.current.error).toBe("");
    act(() => result.current.clear());
    expect(result.current.selectedItems).toEqual([]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("aborts all-results loading when the page unmounts", async () => {
    const deferred = deferredList();
    const { result, unmount } = renderHook(useIntakeSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllIntakeBatchSummaries).mock.calls[0][1];
    unmount();
    expect(signal?.aborted).toBe(true);
    deferred.resolve(items);
    await completion;
  });
});
