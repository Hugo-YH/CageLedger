import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useListPageBounds } from "../hooks/useListPageBounds";

export const WorkspaceMemory = createContext<Map<string, unknown> | null>(null);

export function useWorkspaceMemory<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const memory = useContext(WorkspaceMemory);
  const read = () => ({ key, memory, value: memory?.has(key) ? (memory.get(key) as T) : initial });
  const [state, setState] = useState(read);
  // The same component can render another list without an intervening unmount.
  // Never commit the previous list's filters under the next key.
  const current = key === state.key && memory === state.memory ? state : read();
  if (current !== state) setState(current);
  useLayoutEffect(() => {
    state.memory?.set(state.key, state.value);
  }, [state]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      setState((previous) => {
        if (key !== previous.key || memory !== previous.memory) return previous;
        const value = typeof next === "function" ? (next as (value: T) => T)(previous.value) : next;
        return Object.is(previous.value, value) ? previous : { ...previous, value };
      });
    },
    [key, memory],
  );
  return [current.value, setValue];
}

function workspaceScrollTarget() {
  const workspace = document.querySelector<HTMLElement>("[data-ui=workspace]");
  return workspace && /(auto|scroll)/.test(getComputedStyle(workspace).overflowY)
    ? workspace
    : document.scrollingElement;
}

// Several tabs and sublists can share a route. Only the visible list owns
// its scroll position. A detail view must never overwrite that position.
const activeList = "workspace:active-list";
const pendingList = "workspace:restoring-list";

/** Snapshot at confirmed navigation, not on every scroll event. */
export function useSaveWorkspaceScroll() {
  const memory = useContext(WorkspaceMemory);
  return useCallback(
    (key: string, reset = false) => {
      const target = workspaceScrollTarget();
      const current = memory?.get(activeList);
      if (!target) return;
      const list = typeof current === "string" ? current : key;
      // Navigating away from a still-loading list must not replace the last
      // valid position with the skeleton's shorter scroll extent.
      if (memory?.get(pendingList) !== list) memory?.set(`${list}:scroll`, target.scrollTop);
      if (reset) target.scrollTop = 0;
    },
    [memory],
  );
}

/** A null key suspends a hidden list. Background refreshes preserve user scrolling. */
export function useWorkspaceScroll(key: string | null, ready: boolean, page?: number) {
  const memory = useContext(WorkspaceMemory);
  const previous = useRef<{ key: string; page?: number } | null>(null);
  useLayoutEffect(() => {
    if (!memory || !key) {
      previous.current = null;
      return;
    }
    memory.set(activeList, key);
    const changePage = previous.current?.key === key && previous.current.page !== page;
    previous.current = { key, page };
    if (changePage) memory.delete(`${key}:scroll`);
    if (memory.has(`${key}:scroll`)) {
      memory.set(pendingList, key);
    } else {
      const target = workspaceScrollTarget();
      if (target) target.scrollTop = 0;
    }
    return () => {
      if (memory.get(activeList) === key) memory.delete(activeList);
      if (memory.get(pendingList) === key) memory.delete(pendingList);
    };
  }, [memory, key, page]);
  useEffect(() => {
    if (!memory || !key || !ready || memory.get(pendingList) !== key) return;
    const saved = memory.get(`${key}:scroll`);
    const target = workspaceScrollTarget();
    if (typeof saved !== "number" || !target) return;
    const before = target.scrollTop;
    let restoreFrame = 0;
    // Ant Table measures its header after mounting. Restore after that
    // frame, unless the user has already scrolled the newly loaded list.
    const measureFrame = requestAnimationFrame(() => {
      restoreFrame = requestAnimationFrame(() => {
        if (memory.get(pendingList) !== key) return;
        memory.delete(pendingList);
        if (target === workspaceScrollTarget() && target.scrollTop === before) target.scrollTop = saved;
      });
    });
    return () => {
      cancelAnimationFrame(measureFrame);
      cancelAnimationFrame(restoreFrame);
    };
  }, [memory, key, ready, page]);
}

/** Only current, authorized results can validate a remembered page. */
export function useWorkspaceListScroll(
  key: string | null,
  page: number,
  onPage: (page: number) => void,
  result: { total: number; limit: number } | undefined,
  queryRoot: readonly unknown[],
) {
  const pages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;
  const ready = Boolean(key && result);
  useListPageBounds(page, pages, ready, onPage, queryRoot);
  useWorkspaceScroll(key, ready && page <= pages, page);
}
