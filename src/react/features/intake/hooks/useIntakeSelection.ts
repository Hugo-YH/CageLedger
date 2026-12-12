import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { listAllIntakeBatchSummaries } from "../../../api/intake";
import type { IntakeBatchListItem, IntakeListParams } from "../../../api/contracts";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { intakeBatchSummary } from "../intakeBatchSummary";

type VisiblePage = { page: { total: number; offset?: number }; items: IntakeBatchListItem[] };

function coversPage(items: IntakeBatchListItem[], visible: VisiblePage) {
  const ids = new Set(items.map((item) => item.id));
  return (
    items.length === visible.page.total && ids.size === items.length && visible.items.every((item) => ids.has(item.id))
  );
}

export function useIntakeSelection(params?: IntakeListParams, visible?: VisiblePage) {
  const [selectedItems, setSelectedItems] = useState<IntakeBatchListItem[]>([]);
  const [selectingAll, setSelectingAll] = useState(false);
  const [selectedAll, setAllFilteredSelected] = useState(false);
  const allFilteredSelected = selectedAll && (!visible || coversPage(selectedItems, visible));
  const latestPage = useRef(visible);
  const offset = visible?.page.offset ?? params?.offset;
  const pending = params?.status === "pending";
  const statuses = params?.columnFilters?.status;
  const purposes = params?.columnFilters?.intakePurpose;
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const request = useLatestRequest();

  // Only a successful, complete page proves a selected id has left the list.
  // A partial page can disprove select-all but cannot invalidate other pages.
  useLayoutEffect(() => {
    if (!visible) return;
    latestPage.current = visible;
    if (selectedAll && !allFilteredSelected) setAllFilteredSelected(false);
    if (!selectedItems.length || offset !== 0 || visible.items.length !== visible.page.total) return;
    const ids = new Set(visible.items.map((item) => item.id));
    if (ids.size === visible.page.total && selectedItems.some((item) => !ids.has(item.id))) {
      setSelectedItems((current) => current.filter((item) => ids.has(item.id)));
    }
  }, [visible, offset, selectedItems, selectedAll, allFilteredSelected]);

  const cancelPending = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    request.invalidate();
    setSelectingAll(false);
    setAllFilteredSelected(false);
  }, [request]);
  useEffect(() => () => controller.current?.abort(), []);

  const clear = useCallback(() => {
    cancelPending();
    setSelectedItems([]);
    setError("");
  }, [cancelPending]);

  const toggleAll = useCallback(
    async (params: IntakeListParams, onScopeChanged?: () => void) => {
      if (controller.current || allFilteredSelected) {
        clear();
        return;
      }
      const isCurrent = request.begin();
      const current = new AbortController();
      controller.current = current;
      setSelectingAll(true);
      setError("");
      try {
        const items = await listAllIntakeBatchSummaries(params, current.signal);
        if (isCurrent()) {
          const latest = latestPage.current;
          if (
            (visible && !coversPage(items, visible)) ||
            (latest && latest !== visible && !coversPage(items, latest))
          ) {
            setSelectedItems([]);
            setAllFilteredSelected(false);
            setError("全选期间筛选结果有变化，已清空选择。请核对刷新后的列表并重试。");
            onScopeChanged?.();
            return;
          }
          setSelectedItems(items.map(intakeBatchSummary));
          setAllFilteredSelected(items.length > 0);
        }
      } catch (cause) {
        if (isCurrent()) {
          setError(cause instanceof Error ? cause.message : "无法读取全部待接收批次");
        }
      } finally {
        if (isCurrent()) {
          controller.current = null;
          setSelectingAll(false);
        }
      }
    },
    [allFilteredSelected, clear, request, visible],
  );

  const toggle = useCallback(
    (item: IntakeBatchListItem, checked: boolean) => {
      cancelPending();
      setError("");
      setSelectedItems((current) =>
        checked
          ? [...current.filter((selected) => selected.id !== item.id), intakeBatchSummary(item)]
          : current.filter((selected) => selected.id !== item.id),
      );
    },
    [cancelPending],
  );

  const togglePage = useCallback(
    (rows: IntakeBatchListItem[], checked: boolean) => {
      cancelPending();
      setError("");
      setSelectedItems((current) => {
        const next = new Map(current.map((item) => [item.id, item]));
        for (const item of rows) {
          if (!checked) next.delete(item.id);
          // A page change must not replace versions already selected on another page.
          else if (!next.has(item.id)) next.set(item.id, intakeBatchSummary(item));
        }
        return [...next.values()];
      });
    },
    [cancelPending],
  );

  const remove = useCallback(
    (ids: string[]) => {
      cancelPending();
      const removed = new Set(ids);
      setSelectedItems((current) => current.filter((item) => !removed.has(item.id)));
    },
    [cancelPending],
  );

  // Edits can affect server-only filters. Never replace the version the user
  // selected with a newly saved version that may no longer match.
  const deselectEdited = useCallback((items: IntakeBatchListItem[]) => remove(items.map((item) => item.id)), [remove]);

  const update = useCallback(
    (items: IntakeBatchListItem[]) => {
      // Batch status changes may retain rows that still match the filter.
      const excluded = new Set(
        items
          .filter(
            (item) =>
              (pending && item.status === "received") ||
              (statuses?.length && !statuses.includes(item.status)) ||
              (purposes?.length && !purposes.includes(item.intakePurpose || "housing")),
          )
          .map((item) => item.id),
      );
      if (controller.current || excluded.size) cancelPending();
      const byId = new Map(items.map((item) => [item.id, intakeBatchSummary(item)]));
      setSelectedItems((current) =>
        current.filter((item) => !excluded.has(item.id)).map((item) => byId.get(item.id) ?? item),
      );
    },
    [cancelPending, pending, statuses, purposes],
  );

  return {
    selectedItems,
    selectingAll,
    allFilteredSelected,
    error,
    clear,
    toggleAll,
    togglePage,
    toggle,
    remove,
    deselectEdited,
    update,
  };
}
