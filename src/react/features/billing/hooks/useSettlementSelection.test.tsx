import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listAllSettlementCandidates } from "../../../api/settlements";
import type { SettlementCandidate } from "../../../api/contracts";
import { useSettlementSelection } from "./useSettlementSelection";
import { useSettlementSelectionCheck } from "./useSettlementSelectionCheck";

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

describe("cross-page settlement actions", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  function options() {
    return {
      params,
      total: 2,
      selected: [items[0]],
      scope: null,
      offPage: true,
      blocked: false,
      onFailure: vi.fn(),
      onChanged: vi.fn(),
    };
  }

  it("does not re-read a visible-only selection", async () => {
    const action = vi.fn(async () => {});
    const { result } = renderHook(() => useSettlementSelectionCheck({ ...options(), offPage: false }));
    await act(() => result.current.run(action));
    expect(action).toHaveBeenCalledOnce();
    expect(listAllSettlementCandidates).not.toHaveBeenCalled();
  });

  it.each([
    [items[1], items[1]],
    [{ ...items[0], totalAmount: 11 }, items[1]],
    [{ ...items[0], workflowStatus: "statement_sent" }, items[1]],
    [{ ...items[0], iacucs: ["B"] }, items[1]],
    [{ ...items[0], id: "replaced" }, items[1]],
  ])("rejects changed rows and duplicate pages without any action (case %#)", async (first, second) => {
    const props = options();
    const action = vi.fn(async () => {});
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce([first, second]);
    const { result } = renderHook(() => useSettlementSelectionCheck(props));
    await act(() => result.current.run(action));
    expect(props.onChanged).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
  });

  it("does not withdraw after permission changes on a previously selected page", async () => {
    const selected = [{ ...items[0], workflowId: "existing", canWithdraw: true }];
    const props = { ...options(), selected };
    const action = vi.fn(async () => {});
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce([{ ...selected[0], canWithdraw: false }, items[1]]);
    const { result } = renderHook(() => useSettlementSelectionCheck(props));
    await act(() => result.current.run(action));
    expect(props.onChanged).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
  });

  it("rechecks previously excluded rows when an all-filtered selection becomes incomplete", async () => {
    const props = { ...options(), scope: new Set(["a", "b"]) };
    const action = vi.fn(async () => {});
    const { result } = renderHook(() => useSettlementSelectionCheck(props));
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce([items[0], { ...items[1], totalAmount: null }]);
    await act(() => result.current.run(action));
    expect(action).toHaveBeenCalledOnce();
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce(items);
    await act(() => result.current.run(action));
    expect(props.onChanged).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledOnce();
  });

  it("keeps a failed read retryable, runs only once, and ignores stale responses", async () => {
    const props = options();
    const action = vi.fn(async () => {});
    const { result, rerender } = renderHook(useSettlementSelectionCheck, { initialProps: props });
    vi.mocked(listAllSettlementCandidates).mockRejectedValueOnce(new Error("offline"));
    await act(() => result.current.run(action));
    expect(props.onFailure).toHaveBeenCalledOnce();
    expect(props.onChanged).not.toHaveBeenCalled();
    const read = delayedList();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.run(action);
      void result.current.run(action);
    });
    expect(result.current.checking).toBe(true);
    expect(listAllSettlementCandidates).toHaveBeenCalledTimes(2);
    rerender({ ...props, params: { ...params, offset: 10 } });
    expect(vi.mocked(listAllSettlementCandidates).mock.calls[1][1]?.aborted).toBe(true);
    await act(async () => {
      read.resolve(items);
      await pending;
    });
    expect(action).not.toHaveBeenCalled();
    vi.mocked(listAllSettlementCandidates).mockResolvedValueOnce(items);
    await act(() => result.current.run(action));
    expect(action).toHaveBeenCalledOnce();
    expect(result.current.checking).toBe(false);
  });
});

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
