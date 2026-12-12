import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listAllSettlementCandidates } from "../../../api/settlements";
import type { SettlementCandidate } from "../../../api/contracts";
import { useSettlementSelection } from "./useSettlementSelection";

vi.mock("../../../api/settlements", () => ({ listAllSettlementCandidates: vi.fn() }));
const items: SettlementCandidate[] = ["a", "b"].map((id) => ({
  id,
  month: "2026-08",
  pi: id,
  iacucs: [],
  manager: "",
  totalAmount: 10,
}));
const params = { limit: 10, offset: 0 };

function delayedList() {
  let resolve!: (items: SettlementCandidate[]) => void;
  const promise = new Promise<SettlementCandidate[]>((fulfill) => {
    resolve = fulfill;
  });
  vi.mocked(listAllSettlementCandidates).mockReturnValueOnce(promise);
  return { resolve };
}

describe("settlement selection", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("rejects a replacement visible row even when the result count did not change", async () => {
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce(items);
    const { result } = renderHook(() => useSettlementSelection());
    await act(async () => result.current.toggleAll(params, true, 2, ["a", "replaced"]));
    expect(result.current.allFilteredSelected).toBe(false);
    expect(result.current.selectedCandidates).toEqual([]);
    expect(result.current.error).toContain("范围已变化");
  });

  it("changes only eligible rows on the current page and keeps zero amount candidates", () => {
    const { result } = renderHook(useSettlementSelection);
    const page = [
      { ...items[1], totalAmount: 0 },
      { ...items[1], id: "invalid", totalAmount: null },
    ];
    act(() => result.current.toggle(items[0], true));
    act(() => result.current.togglePage(page, true));
    act(() => result.current.togglePage(page, true));
    expect(result.current.selectedCandidates.map((item) => item.id)).toEqual(["a", "b"]);
    act(() => result.current.togglePage(page, false));
    expect(result.current.selectedCandidates).toEqual([items[0]]);
  });

  it("does not claim full selection for duplicate, incomplete or unavailable results", async () => {
    const { result } = renderHook(useSettlementSelection);
    for (const rows of [[items[0], items[0]], [items[0]], items.map((item) => ({ ...item, totalAmount: null }))]) {
      vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce(rows);
      await act(async () => result.current.toggleAll(params, true, 2));
      expect(result.current.allFilteredSelected).toBe(false);
      expect(result.current.selectedCandidates).toEqual([]);
      expect(result.current.error).not.toBe("");
    }
  });

  it("keeps the user's manual selection when an old select-all response arrives", async () => {
    const deferred = delayedList();
    const { result } = renderHook(useSettlementSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllSettlementCandidates).mock.calls[0][1];
    act(() => {
      result.current.toggle(items[0], true);
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selectedCandidates).toEqual([items[0]]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("clears pending selection on a filter change without accepting its late result", async () => {
    const deferred = delayedList();
    const { result } = renderHook(useSettlementSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    act(() => {
      result.current.clear();
    });
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selectedCandidates).toEqual([]);
    expect(result.current.selectingAll).toBe(false);
  });

  it("does not start a second request on synchronous repeated clicks", async () => {
    const deferred = delayedList();
    const { result } = renderHook(useSettlementSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
      void result.current.toggleAll(params);
    });
    expect(listAllSettlementCandidates).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
  });

  it("reports failure, allows retry, and only selects calculable candidates", async () => {
    vi.mocked(listAllSettlementCandidates).mockRejectedValueOnce(new Error("网络失败"));
    const { result } = renderHook(useSettlementSelection);
    await act(async () => {
      await result.current.toggleAll(params);
    });
    expect(result.current.error).toBe("网络失败");
    expect(result.current.selectingAll).toBe(false);
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce([items[0], { ...items[1], totalAmount: null }]);
    await act(async () => {
      await result.current.toggleAll(params);
    });
    expect(result.current.error).toBe("");
    expect(result.current.selectedCandidates).toEqual([items[0]]);
  });

  it("keeps completed select-all across pagination and removes only successful writes", async () => {
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce(items);
    const { result } = renderHook(useSettlementSelection);
    await act(async () => {
      await result.current.toggleAll(params);
    });
    act(() => {
      result.current.cancelPending();
    });
    expect(result.current.allFilteredSelected).toBe(true);
    act(() => {
      result.current.removeCompleted(new Set([items[0].id]));
    });
    expect(result.current.selectedCandidates).toEqual([items[1]]);
  });

  it("aborts the read on unmount", async () => {
    const deferred = delayedList();
    const { result, unmount } = renderHook(useSettlementSelection);
    let completion: Promise<void> | undefined;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllSettlementCandidates).mock.calls[0][1];
    unmount();
    expect(signal?.aborted).toBe(true);
    deferred.resolve(items);
    await completion;
  });
});
