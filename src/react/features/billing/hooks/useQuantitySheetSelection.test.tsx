import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listAllQuantitySheetIds } from "../../../api/quantitySheets";
import { useQuantitySheetSelection } from "./useQuantitySheetSelection";

vi.mock("../../../api/quantitySheets", () => ({ listAllQuantitySheetIds: vi.fn() }));

const items = ["b", "a"];
const params = { limit: 10, offset: 0 };

function delayedList() {
  let resolve!: (items: string[]) => void;
  const promise = new Promise<string[]>((fulfill) => {
    resolve = fulfill;
  });
  vi.mocked(listAllQuantitySheetIds).mockReturnValueOnce(promise);
  return { resolve };
}

describe("saved quantity sheet selection", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("rejects a replacement visible row even when the result count did not change", async () => {
    vi.mocked(listAllQuantitySheetIds).mockResolvedValueOnce(items);
    const { result } = renderHook(() => useQuantitySheetSelection());
    await act(async () => result.current.toggleAll(params, true, 2, ["a", "replaced"]));
    expect(result.current.allFilteredSelected).toBe(false);
    expect(result.current.selected).toEqual([]);
    expect(result.current.error).toContain("范围已变化");
  });

  it("cancels an old select-all read without accepting its result after clearing the scope", async () => {
    const deferred = delayedList();
    const { result } = renderHook(useQuantitySheetSelection);
    let completion!: Promise<void>;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllQuantitySheetIds).mock.calls[0][1];
    act(() => result.current.clear());
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selected).toEqual([]);
    expect(result.current.selectingAll).toBe(false);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("keeps the other pages and never duplicates ids when toggling a page", () => {
    const { result } = renderHook(() => useQuantitySheetSelection());
    act(() => result.current.toggle("other", true));
    act(() => result.current.togglePage(["first", "second"], true));
    act(() => result.current.togglePage(["first", "second"], true));
    expect(result.current.selected).toEqual(["other", "first", "second"]);
    act(() => result.current.togglePage(["first", "second"], false));
    expect(result.current.selected).toEqual(["other"]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("clears fully selected pages without fetching and refreshes a changed result set on explicit select", async () => {
    const { result } = renderHook(useQuantitySheetSelection);
    act(() => result.current.togglePage(["b", "a"], true));
    await act(async () => result.current.toggleAll(params, false));
    expect(result.current.selected).toEqual([]);
    expect(listAllQuantitySheetIds).not.toHaveBeenCalled();
    vi.mocked(listAllQuantitySheetIds)
      .mockResolvedValueOnce(items)
      .mockResolvedValueOnce([...items, "c"]);
    await act(async () => result.current.toggleAll(params, true));
    await act(async () => result.current.toggleAll(params, true));
    expect(result.current.selected).toEqual(["b", "a", "c"]);
    vi.mocked(listAllQuantitySheetIds).mockResolvedValueOnce(["b", "a", "a"]);
    await act(async () => result.current.toggleAll(params, true, 3));
    expect(result.current.selected).toEqual([]);
    expect(result.current.error).toContain("范围已变化");
  });

  it("preserves a new manual selection when a cancelled select-all response arrives", async () => {
    const deferred = delayedList();
    const { result } = renderHook(useQuantitySheetSelection);
    let completion!: Promise<void>;
    act(() => {
      completion = result.current.toggleAll(params);
      result.current.toggle("b", true);
    });
    await act(async () => {
      deferred.resolve(items);
      await completion;
    });
    expect(result.current.selected).toEqual(["b"]);
    expect(result.current.allFilteredSelected).toBe(false);
  });

  it("retains server order across rerenders and appends a reselected ID without sorting the selection", async () => {
    vi.mocked(listAllQuantitySheetIds).mockResolvedValueOnce(items);
    const { result, rerender } = renderHook(useQuantitySheetSelection);
    await act(async () => result.current.toggleAll(params));
    rerender();
    expect(result.current.selected).toEqual(["b", "a"]);
    expect(result.current.allFilteredSelected).toBe(true);
    act(() => {
      result.current.toggle("b", false);
      result.current.toggle("b", true);
    });
    expect(result.current.selected).toEqual(["a", "b"]);
    act(() => result.current.clear());
    expect(result.current.selected).toEqual([]);
  });

  it("prevents duplicate requests and lets a failed select-all request be retried", async () => {
    vi.mocked(listAllQuantitySheetIds).mockRejectedValueOnce(new Error("网络失败"));
    const { result } = renderHook(useQuantitySheetSelection);
    await act(async () => {
      await Promise.all([result.current.toggleAll(params), result.current.toggleAll(params)]);
    });
    expect(listAllQuantitySheetIds).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("网络失败");
    expect(result.current.allFilteredSelected).toBe(false);
    vi.mocked(listAllQuantitySheetIds).mockResolvedValueOnce(items);
    await act(async () => result.current.toggleAll(params));
    expect(result.current.error).toBe("");
    expect(result.current.selected).toEqual(["b", "a"]);
  });

  it("aborts the read on unmount", async () => {
    const deferred = delayedList();
    const { result, unmount } = renderHook(useQuantitySheetSelection);
    let completion!: Promise<void>;
    act(() => {
      completion = result.current.toggleAll(params);
    });
    const signal = vi.mocked(listAllQuantitySheetIds).mock.calls[0][1];
    unmount();
    expect(signal?.aborted).toBe(true);
    deferred.resolve(items);
    await completion;
  });
});
