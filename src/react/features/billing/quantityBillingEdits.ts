import type { Dispatch, SetStateAction } from "react";
import type { CustomBillingSegment, QuantitySheet } from "../../api/contracts";
import { createCustomBillingSegment, type QuantitySheetValidationIssue } from "../../../domain/quantitySheets";

export function quantityBillingEdits(
  setDraft: Dispatch<SetStateAction<QuantitySheet>>,
  setValidationIssues: Dispatch<SetStateAction<QuantitySheetValidationIssue[]>>,
  price: number,
) {
  function setFreeCageEnabled(enabled: boolean) {
    setDraft((current) => ({
      ...current,
      preferredFreeCages: enabled ? current.preferredFreeCages : null,
      freeCagePriority: enabled ? 1 : null,
    }));
  }

  function setFullExemption(enabled: boolean) {
    setDraft((current) => ({
      ...current,
      fullExemption: enabled,
      preferredFreeCages: enabled ? null : current.preferredFreeCages,
      freeCagePriority: enabled ? null : current.freeCagePriority,
      tierCagePriority: enabled ? null : current.tierCagePriority,
    }));
  }

  function setTierPriorityEnabled(enabled: boolean) {
    setDraft((current) => ({
      ...current,
      tierCagePriority: enabled ? 1 : null,
    }));
  }

  function addCustomBillingSegment() {
    setDraft((current) => ({
      ...current,
      customBillingEnabled: true,
      customUnitPrice: null,
      customBillingSegments: [...current.customBillingSegments, createCustomBillingSegment(current.month, price)],
    }));
  }

  function updateCustomBillingSegment(id: string, update: Partial<CustomBillingSegment>) {
    const changed = new Set(Object.keys(update));
    const datesChanged = changed.has("startDate") || changed.has("endDate");
    if (datesChanged) {
      changed.add("startDate");
      changed.add("endDate");
    }
    if (changed.has("quantityMode")) changed.add("quantity");
    setValidationIssues((current) =>
      current.filter(
        (issue) =>
          issue.field !== "customBillingSegments" ||
          (!(issue.segmentId === id && issue.segmentField && changed.has(issue.segmentField)) &&
            !(!issue.segmentId && (datesChanged || changed.has("quantityMode")))),
      ),
    );
    setDraft((current) => ({
      ...current,
      customBillingSegments: current.customBillingSegments.map((segment) =>
        segment.id === id ? { ...segment, ...update } : segment,
      ),
    }));
  }

  function removeCustomBillingSegment(id: string) {
    setValidationIssues((current) =>
      current.filter(
        (issue) => issue.field !== "customBillingSegments" || (issue.segmentId !== id && Boolean(issue.segmentId)),
      ),
    );
    setDraft((current) => {
      const customBillingSegments = current.customBillingSegments.filter((segment) => segment.id !== id);
      return {
        ...current,
        customBillingSegments,
        customBillingEnabled: customBillingSegments.length > 0,
        customUnitPrice: customBillingSegments.length ? current.customUnitPrice : null,
      };
    });
  }

  return {
    setFreeCageEnabled,
    setFullExemption,
    setTierPriorityEnabled,
    addCustomBillingSegment,
    updateCustomBillingSegment,
    removeCustomBillingSegment,
  };
}
