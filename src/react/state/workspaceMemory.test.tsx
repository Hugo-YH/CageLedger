import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { WorkspaceMemoryProvider } from "./WorkspaceMemoryProvider";
import {
  WorkspaceMemory,
  useWorkspaceMemory,
  useWorkspaceScroll,
  useSaveWorkspaceScroll,
  useWorkspaceListScroll,
} from "./workspaceMemory";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function List({ scope }: { scope: string }) {
  const [page, setPage] = useWorkspaceMemory(`${scope}:page`, 1);
  return <button onClick={() => setPage((value) => value + 1)}>第{page}页</button>;
}
function Workspace() {
  const [scope, setScope] = useState("billing");
  const [actor, setActor] = useState("first");
  return (
    <>
      <button onClick={() => setScope(scope === "billing" ? "workflow" : "billing")}>切换业务</button>
      <button onClick={() => setActor("second")}>切换账号</button>
      <WorkspaceMemoryProvider key={actor}>
        <List key={scope} scope={scope} />
      </WorkspaceMemoryProvider>
    </>
  );
}
describe("workspace UI memory", () => {
  it("keeps same-instance scope changes separate and ignores obsolete setters", () => {
    const { result, rerender } = renderHook(({ key }) => useWorkspaceMemory(key, 1), {
      wrapper: WorkspaceMemoryProvider,
      initialProps: { key: "batch:page" },
    });
    const updateBatches = result.current[1];
    act(() => updateBatches(4));
    rerender({ key: "pool:page" });
    expect(result.current[0]).toBe(1);
    act(() => updateBatches(8));
    expect(result.current[0]).toBe(1);
    act(() => result.current[1]((page) => page + 1));
    rerender({ key: "batch:page" });
    expect(result.current[0]).toBe(4);
    rerender({ key: "pool:page" });
    expect(result.current[0]).toBe(2);
  });

  it("remembers each unmounted list independently and clears on account change", () => {
    render(<Workspace />);
    fireEvent.click(screen.getByRole("button", { name: "第1页" }));
    fireEvent.click(screen.getByText("切换业务"));
    expect(screen.getByRole("button", { name: "第1页" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("切换业务"));
    expect(screen.getByRole("button", { name: "第2页" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("切换账号"));
    expect(screen.getByRole("button", { name: "第1页" })).toBeInTheDocument();
  });
});

function scrollHarness() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const owner = document.createElement("main");
  owner.dataset.ui = "workspace";
  owner.style.overflowY = "auto";
  document.body.append(owner);
  const memory = new Map<string, unknown>([["list:scroll", 180]]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WorkspaceMemory.Provider value={memory}>{children}</WorkspaceMemory.Provider>
  );
  function frame() {
    const current = [...frames];
    frames.clear();
    act(() => {
      current.forEach(([, callback]) => callback(0));
    });
  }
  return { owner, wrapper, frame, frames, memory };
}

it("restores the active tab on detail return and preserves a pending restore across fast navigation", () => {
  const { owner, wrapper, frame, memory } = scrollHarness();
  const { result, rerender, unmount } = renderHook<
    ReturnType<typeof useSaveWorkspaceScroll>,
    { key: string | null; ready: boolean; page: number }
  >(
    ({ key, ready, page }) => {
      useWorkspaceScroll(key, ready, page);
      return useSaveWorkspaceScroll();
    },
    { wrapper, initialProps: { key: "list", ready: true, page: 1 } },
  );
  frame();
  frame();
  owner.scrollTop = 310;
  act(() => result.current("route", true));
  expect(owner.scrollTop).toBe(0);
  rerender({ key: null, ready: false, page: 1 });
  owner.scrollTop = 85;
  act(() => result.current("route"));
  expect(memory.get("list:scroll")).toBe(310);
  rerender({ key: "list", ready: false, page: 1 });
  owner.scrollTop = 0;
  act(() => result.current("route"));
  expect(memory.get("list:scroll")).toBe(310);
  rerender({ key: "list", ready: true, page: 1 });
  frame();
  frame();
  expect(owner.scrollTop).toBe(310);
  rerender({ key: "list", ready: true, page: 2 });
  expect(owner.scrollTop).toBe(0);
  owner.scrollTop = 42;
  rerender({ key: "other", ready: true, page: 1 });
  expect(owner.scrollTop).toBe(0);
  unmount();
  owner.remove();
});

it("does not override scrolling during the measurement frame", () => {
  const { owner, wrapper, frame } = scrollHarness();
  const { unmount } = renderHook(() => useWorkspaceScroll("list", true), { wrapper });
  frame();
  owner.scrollTop = 99;
  frame();
  expect(owner.scrollTop).toBe(99);
  unmount();
  owner.remove();
});

it("bounds a saved page only after the current list responds and clears its obsolete position", () => {
  const { owner, wrapper: Memory, frames, memory } = scrollHarness();
  const client = new QueryClient();
  const root = ["results"] as const;
  client.setQueryData([...root, 2], { count: 10 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <Memory>{children}</Memory>
    </QueryClientProvider>
  );
  const { result, rerender, unmount } = renderHook(
    ({ ready }) => {
      const [page, onPage] = useWorkspaceMemory("list:page", 4);
      useWorkspaceListScroll("list", page, onPage, ready ? { total: 12, limit: 10 } : undefined, root);
      return page;
    },
    { wrapper, initialProps: { ready: false } },
  );
  expect(result.current).toBe(4);
  expect(frames.size).toBe(0);
  rerender({ ready: true });
  expect(result.current).toBe(2);
  expect(client.getQueryState([...root, 2])?.isInvalidated).toBe(true);
  expect(memory.has("list:scroll")).toBe(false);
  expect(owner.scrollTop).toBe(0);
  unmount();
  client.clear();
  owner.remove();
});

it("restores once after the measurement frame and keeps later user scrolling", () => {
  const { owner, wrapper, frame, frames } = scrollHarness();
  const { rerender, unmount } = renderHook(({ ready }) => useWorkspaceScroll("list", ready), {
    wrapper,
    initialProps: { ready: true },
  });
  frame();
  expect(owner.scrollTop).toBe(0);
  expect(frames.size).toBe(1);
  frame();
  expect(owner.scrollTop).toBe(180);
  owner.scrollTop = 55;
  rerender({ ready: false });
  rerender({ ready: true });
  frame();
  expect(owner.scrollTop).toBe(55);
  unmount();
  owner.remove();
});

it("cancels a pending restore when the list is unmounted", () => {
  const { owner, wrapper, frame, frames } = scrollHarness();
  const { unmount } = renderHook(() => useWorkspaceScroll("list", true), { wrapper });
  frame();
  unmount();
  expect(frames.size).toBe(0);
  owner.scrollTop = 55;
  frame();
  expect(owner.scrollTop).toBe(55);
  owner.remove();
});
