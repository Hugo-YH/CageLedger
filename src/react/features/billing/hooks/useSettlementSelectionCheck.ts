import { useLayoutEffect, useRef, useState } from "react";

import type { SettlementCandidate, SettlementCandidateListParams } from "../../../api/contracts";
import { listAllSettlementCandidates } from "../../../api/settlements";

/** Keep the comparison identical for a visible row and a selection from an earlier page. */
export function sameSettlementCandidate(item: SettlementCandidate, row: SettlementCandidate) {
  return (
    row.id === item.id &&
    row.totalAmount === item.totalAmount &&
    row.workflowId === item.workflowId &&
    row.workflowStatus === item.workflowStatus &&
    row.hasWorkflow === item.hasWorkflow &&
    row.canWithdraw === item.canWithdraw &&
    row.pi === item.pi &&
    row.month === item.month &&
    row.feeType === item.feeType &&
    row.sourceType === item.sourceType &&
    row.manager === item.manager &&
    row.iacucs.length === item.iacucs.length &&
    row.iacucs.every((code, index) => code === item.iacucs[index])
  );
}

type Options = {
  params: SettlementCandidateListParams;
  total: number;
  selected: SettlementCandidate[];
  scope: Set<string> | null;
  offPage: boolean;
  blocked: boolean;
  onChanged: () => void;
  onFailure: () => void;
};

/** Page absence alone can't prove deletion. Read the filtered set once at the action boundary. */
export function useSettlementSelectionCheck({
  params,
  total,
  selected,
  scope,
  offPage,
  blocked,
  onChanged,
  onFailure,
}: Options) {
  const controller = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);

  useLayoutEffect(() => {
    setChecking(false);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [params, total, selected, scope, blocked, offPage]);

  async function run(action: () => Promise<void>) {
    if (blocked || controller.current || !selected.length) return;
    if (!offPage) return action();
    const check = new AbortController();
    controller.current = check;
    setChecking(true);
    try {
      const fresh = await listAllSettlementCandidates(params, check.signal);
      if (check.signal.aborted) return;
      const byId = new Map(fresh.map((item) => [item.id, item]));
      if (
        fresh.length !== total ||
        byId.size !== total ||
        (scope &&
          (fresh.some((item) => !scope.has(item.id)) ||
            fresh.filter((item) => item.totalAmount != null).length !== selected.length)) ||
        selected.some((item) => {
          const row = byId.get(item.id);
          return !row || !sameSettlementCandidate(item, row);
        })
      ) {
        onChanged();
        return;
      }
    } catch {
      if (!check.signal.aborted) onFailure();
      return;
    } finally {
      if (controller.current === check) {
        controller.current = null;
        setChecking(false);
      }
    }
    return action();
  }

  return { checking, run };
}
