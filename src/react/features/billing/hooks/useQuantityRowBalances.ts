import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { QuantitySheetRow } from "../../../api/contracts";
import type { QuantityRowHandle } from "../components/quantityEntry";

export function useQuantityRowBalances(
  rowRefs: RefObject<Array<QuantityRowHandle | null>>,
  editorRows: QuantitySheetRow[],
  animalDetails: boolean,
) {
  const recalculationFrame = useRef<number | null>(null);
  const calculateBalances = useCallback(() => {
    let animals = 0;
    let cages = 0;
    let hasAnimalBalance = false;
    rowRefs.current.forEach((handle) => {
      if (!handle) return;
      const row = handle.getRow();
      hasAnimalBalance ||= Number(row.animalCount || 0) > 0;
      const autoAnimals = Math.max(animals + Number(row.addedCount || 0) - Number(row.removedCount || 0), 0);
      animals = row.animalCount == null ? autoAnimals : row.animalCount;
      cages = row.cageCount == null ? (animalDetails ? animals : cages) : row.cageCount;
      handle.setCalculated(animals, cages);
    });
    if (hasAnimalBalance) rowRefs.current.forEach((handle) => handle?.clearValidationIssue?.("animalCount"));
  }, [animalDetails, rowRefs]);

  const cancelRecalculation = useCallback(() => {
    if (recalculationFrame.current !== null) cancelAnimationFrame(recalculationFrame.current);
    recalculationFrame.current = null;
  }, []);
  const recalculate = useCallback(() => {
    if (recalculationFrame.current !== null) return;
    // All mounted/edited rows share one pass, reading their current local drafts.
    recalculationFrame.current = requestAnimationFrame(() => {
      recalculationFrame.current = null;
      calculateBalances();
    });
  }, [calculateBalances]);

  useEffect(() => {
    cancelRecalculation();
    recalculate();
    return cancelRecalculation;
  }, [cancelRecalculation, recalculate, editorRows]);

  return recalculate;
}
