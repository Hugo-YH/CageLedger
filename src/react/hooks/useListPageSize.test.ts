import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkspaceMemoryProvider } from "../state/WorkspaceMemoryProvider";
import { useIsMobileLayout } from "./useIsMobileLayout";
import { useListPageSize, useWorkspacePageSize } from "./useListPageSize";

vi.mock("./useIsMobileLayout", () => ({ useIsMobileLayout: vi.fn() }));

it.each([true, false])("initializes once and preserves a manual choice across resize (mobile=%s)", (mobile) => {
  vi.mocked(useIsMobileLayout).mockReturnValue(mobile);
  const { result, rerender } = renderHook(useListPageSize);
  expect(result.current[0]).toBe(mobile ? 10 : 20);
  vi.mocked(useIsMobileLayout).mockReturnValue(!mobile);
  rerender();
  expect(result.current[0]).toBe(mobile ? 10 : 20);
  act(() => result.current[1](50));
  vi.mocked(useIsMobileLayout).mockReturnValue(mobile);
  rerender();
  expect(result.current[0]).toBe(50);
});

it("opens another list with its own layout default and restores the previous selection on return", () => {
  vi.mocked(useIsMobileLayout).mockReturnValue(true);
  const { result, rerender } = renderHook((key: string) => useWorkspacePageSize(key), {
    initialProps: "first",
    wrapper: WorkspaceMemoryProvider,
  });
  expect(result.current[0]).toBe(10);
  act(() => result.current[1](50));
  vi.mocked(useIsMobileLayout).mockReturnValue(false);
  rerender("second");
  expect(result.current[0]).toBe(20);
  rerender("first");
  expect(result.current[0]).toBe(50);
});
