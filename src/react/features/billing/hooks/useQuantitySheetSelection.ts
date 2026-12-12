import { useCallback, useEffect, useRef, useState } from "react";

import type { QuantitySheetListParams } from "../../../api/contracts";
import { listAllQuantitySheetIds } from "../../../api/quantitySheets";
import { useLatestRequest } from "../../../hooks/useLatestRequest";

export function useQuantitySheetSelection() {
  const [selected, setSelected] = useState<string[]>([]);
  const [allFilteredSelected, setAllFilteredSelected] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const request = useLatestRequest();

  const cancelPending = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    request.invalidate();
    setSelectingAll(false);
  }, [request]);

  useEffect(() => () => controller.current?.abort(), []);

  const clear = useCallback(() => {
    cancelPending();
    setSelected([]);
    setAllFilteredSelected(false);
    setError("");
  }, [cancelPending]);

  const toggleAll = useCallback(
    async (
      params: QuantitySheetListParams,
      checked = !allFilteredSelected,
      expectedTotal?: number,
      visibleIds: string[] = [],
    ) => {
      if (controller.current) return;
      if (!checked) {
        clear();
        return;
      }
      const isCurrent = request.begin();
      const current = new AbortController();
      controller.current = current;
      setSelectingAll(true);
      setAllFilteredSelected(true);
      setError("");
      try {
        const ids = await listAllQuantitySheetIds(params, current.signal);
        if (!isCurrent()) return;
        const distinct = new Set(ids);
        if (
          distinct.size !== ids.length ||
          visibleIds.some((id) => !distinct.has(id)) ||
          (expectedTotal !== undefined && expectedTotal !== ids.length)
        ) {
          setSelected([]);
          setAllFilteredSelected(false);
          setError("统计表范围已变化，请刷新列表后重新选择");
          return;
        }
        setSelected(ids);
        setAllFilteredSelected(ids.length > 0);
      } catch (cause) {
        if (isCurrent()) {
          setAllFilteredSelected(false);
          setError(cause instanceof Error ? cause.message : "无法读取全部统计表");
        }
      } finally {
        if (isCurrent()) {
          controller.current = null;
          setSelectingAll(false);
        }
      }
    },
    [allFilteredSelected, clear, request],
  );

  const togglePage = useCallback(
    (ids: string[], checked: boolean) => {
      cancelPending();
      setAllFilteredSelected(false);
      setError("");
      const page = new Set(ids);
      setSelected((current) => (checked ? [...new Set([...current, ...ids])] : current.filter((id) => !page.has(id))));
    },
    [cancelPending],
  );

  const toggle = useCallback((id: string, checked: boolean) => togglePage([id], checked), [togglePage]);
  return { togglePage, selected, allFilteredSelected, selectingAll, error, toggleAll, toggle, clear };
}
