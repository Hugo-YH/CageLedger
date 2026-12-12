import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TableAccount, useListPresentation, useTableIdentity } from "./useListPresentation";
import type { ReactNode } from "react";

vi.mock("../../hooks/useIsMobileLayout", () => ({ useIsMobileLayout: () => false }));
const labels = { manager: "登记人员", pi: "负责人" };
function mount(user: string) {
  return renderHook(
    ({ key, filter }: { key?: string; filter?: string }) => ({
      view: useListPresentation("entries", labels, { manager: filter ? [filter] : [] }, { key }),
      widths: useTableIdentity("entries"),
    }),
    {
      initialProps: { key: "date", filter: "" },
      wrapper: ({ children }: { children: ReactNode }) => (
        <TableAccount.Provider value={user}>{children}</TableAccount.Provider>
      ),
    },
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("restores only whitelisted layout settings for the signed in account", () => {
  const a = mount("a");
  act(() => a.result.current.view.show("actions", false));
  act(() => a.result.current.view.show("manager", false));
  act(() => a.result.current.view.setDensity("small"));
  expect(a.result.current.view.hidden).toEqual(["manager"]);
  a.rerender({ key: "date", filter: "private-filter" });
  expect(a.result.current.view.hidden).toEqual([]);
  a.rerender({ key: "manager", filter: "" });
  expect(a.result.current.view.hidden).toEqual([]);
  const b = mount("b");
  expect(b.result.current.view.density).toBe("middle");
  expect(b.result.current.view.hidden).toEqual([]);
  expect(b.result.current.widths).not.toBe(a.result.current.widths);
  expect(JSON.stringify(localStorage)).not.toContain("private-filter");
  a.unmount();
  const restored = mount("a");
  expect(restored.result.current.view.density).toBe("small");
  expect(restored.result.current.view.hidden).toEqual(["manager"]);
  act(() => restored.result.current.view.restore());
  expect(restored.result.current.view.hidden).toEqual([]);
});

it("keeps the presentation stable across unrelated page renders and refreshes when sorting changes", () => {
  const filters = { manager: ["测试"] };
  const { result, rerender } = renderHook(
    ({ dir }) => useListPresentation("entries", labels, filters, { key: "pi", dir }),
    { initialProps: { dir: "asc" } },
  );
  const first = result.current;
  rerender({ dir: "asc" });
  expect(result.current).toBe(first);
  rerender({ dir: "desc" });
  expect(result.current.sort?.dir).toBe("desc");
  expect(result.current.mandatory("pi")).toBe(true);
  expect(result.current.mandatory("manager")).toBe(true);
});

it("ignores malformed data and keeps controls usable without storage access", () => {
  localStorage.setItem(
    'cageledger:list-layout:v1:["a","entries"]',
    '{"density":"big","hidden":["delete","__proto__",2]}',
  );
  const a = mount("a");
  expect(a.result.current.view.hidden).toEqual([]);
  expect(a.result.current.view.density).toBe("middle");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("storage unavailable");
  });
  act(() => a.result.current.view.setDensity("small"));
  expect(a.result.current.view.density).toEqual("small");
});
