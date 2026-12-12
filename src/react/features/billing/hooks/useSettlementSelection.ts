import { useCallback, useEffect, useRef, useState } from "react";

import { listAllSettlementCandidates } from "../../../api/settlements";
import type { SettlementCandidate, SettlementCandidateListParams } from "../../../api/contracts";
import { useLatestRequest } from "../../../hooks/useLatestRequest";

export function useSettlementSelection() {
  const [selectedCandidates, setSelectedCandidates] = useState<SettlementCandidate[]>([]);
  const [selectedScope, setSelectedScope] = useState<Set<string> | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const allFilteredSelected = Boolean(selectedScope) || selectingAll;
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const request = useLatestRequest();

  const cancelPending = useCallback(() => {
    if (!controller.current) return;
    controller.current.abort();
    controller.current = null;
    request.invalidate();
    setSelectingAll(false);
    setSelectedScope(null);
  }, [request]);
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  const clear = useCallback(() => {
    cancelPending();
    setSelectedCandidates([]);
    setSelectedScope(null);
    setError("");
  }, [cancelPending]);

  const toggleAll = useCallback(
    async (
      params: SettlementCandidateListParams,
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
      setSelectedScope(null);
      setError("");
      try {
        const items = await listAllSettlementCandidates(params, current.signal);
        if (!isCurrent()) return;
        const scope = new Set(items.map((item) => item.id));
        if (
          scope.size !== items.length ||
          visibleIds.some((id) => !scope.has(id)) ||
          (expectedTotal !== undefined && expectedTotal !== items.length)
        ) {
          setSelectedCandidates([]);
          setSelectedScope(null);
          setError("结算范围已变化，请刷新列表后重新选择");
          return;
        }
        const valid = items.filter((item) => item.totalAmount != null);
        setSelectedCandidates(valid);
        setSelectedScope(valid.length > 0 ? scope : null);
        if (!valid.length) setError("当前范围没有可选择的结算项，请核查金额或调整筛选");
      } catch (cause) {
        if (isCurrent()) {
          setSelectedScope(null);
          setError(cause instanceof Error ? cause.message : "无法读取全部结算项");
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

  const toggle = useCallback(
    (candidate: SettlementCandidate, checked: boolean) => {
      cancelPending();
      setSelectedScope(null);
      setError("");
      setSelectedCandidates((current) =>
        checked
          ? [...current.filter((item) => item.id !== candidate.id), candidate]
          : current.filter((item) => item.id !== candidate.id),
      );
    },
    [cancelPending],
  );

  const togglePage = useCallback(
    (items: SettlementCandidate[], checked: boolean) => {
      cancelPending();
      setSelectedScope(null);
      setError("");
      const eligible = items.filter((item) => item.totalAmount != null);
      setSelectedCandidates((current) => {
        const next = new Map(current.map((candidate) => [candidate.id, candidate]));
        for (const item of eligible) {
          if (checked) next.set(item.id, item);
          else next.delete(item.id);
        }
        return [...next.values()];
      });
    },
    [cancelPending],
  );

  const removeCompleted = useCallback(
    (ids: Set<string>) => {
      cancelPending();
      setSelectedCandidates((current) => current.filter((candidate) => !ids.has(candidate.id)));
      setSelectedScope(null);
    },
    [cancelPending],
  );

  return {
    selectedCandidates,
    selectedScope,
    allFilteredSelected,
    selectingAll,
    error,
    toggleAll,
    togglePage,
    toggle,
    clear,
    cancelPending,
    removeCompleted,
  };
}
