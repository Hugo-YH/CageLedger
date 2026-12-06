import dayjs from "dayjs";
import type { QuantitySheet, QuantitySheetRow } from "../../api/contracts";
import { createQuantityRow, normalizeQuantitySheet } from "../../../domain/quantitySheets";
import { formatPersonNames } from "../../../domain/personNames";

export const QUANTITY_ROWS_PER_PAGE = 31;

export function defaultQuantitySheetMonth() {
  const today = dayjs();
  const month = today.date() <= 15 ? today.subtract(1, "month") : today;
  return month.format("YYYY-MM");
}

export function quantityAutoFillState(
  value: string,
  source: string | undefined,
  matched: boolean,
  personNames = false,
) {
  const normalize = personNames ? formatPersonNames : (text: string) => text.trim();
  const hasSource = matched && Boolean(source?.trim());
  const differs = hasSource && normalize(value) !== normalize(source!);
  return {
    label: hasSource
      ? differs
        ? "已手动调整"
        : "自动带入"
      : value.trim()
        ? "手动填写"
        : matched
          ? "来源未提供"
          : undefined,
    canRestore: Boolean(differs),
  };
}

/** Display-only receipt for this account's entry session, not a cached business object. */
export type QuantitySaveReceipt = Pick<QuantitySheet, "id" | "iacuc" | "month" | "roomName"> & { savedAt: string };

export function makeEditorRows(sheet: QuantitySheet) {
  const count = Math.max(sheet.pageCount, 1) * QUANTITY_ROWS_PER_PAGE;
  return Array.from({ length: count }, (_, index) => sheet.rows[index] || createQuantityRow(sheet.month, index === 0));
}
export function hasRowContent(row: QuantitySheetRow) {
  return Boolean(row.date || row.addedCount || row.removedCount || row.animalCount != null || row.cageCount != null);
}

export function collectQuantitySheet(
  draft: QuantitySheet,
  rowHandles: Array<{ getRow: () => QuantitySheetRow } | null>,
  metadata: Pick<QuantitySheet, "manager" | "roomManager" | "billingUnit" | "animalDetailEnabled">,
) {
  const snapshot = rowHandles.map((handle) => handle?.getRow()).filter((row): row is QuantitySheetRow => Boolean(row));
  return normalizeQuantitySheet({
    ...draft,
    ...metadata,
    rows: snapshot.filter(hasRowContent),
    pageCount: Math.max(Math.ceil(snapshot.length / QUANTITY_ROWS_PER_PAGE), 1),
  });
}

export function saveHint(rows: QuantitySheetRow[], animalDetails: boolean) {
  return `${Math.max(rows.length / QUANTITY_ROWS_PER_PAGE, 1)} 页 · ${rows.filter(hasRowContent).length} 行 · ${animalDetails ? "记录动物数量" : "仅记录笼数"}`;
}

export function hasExpandedBillingOptions(sheet: QuantitySheet) {
  return Boolean(
    sheet.fullExemption ||
    sheet.customBillingSegments.length > 0 ||
    sheet.tierCagePriority !== null ||
    Number(sheet.preferredFreeCages || 0) > 0 ||
    sheet.freeCagePriority !== null,
  );
}
