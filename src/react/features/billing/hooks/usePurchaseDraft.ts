import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { PurchaseCandidate } from "../../../../contracts/husbandry";
import type { QuantitySheet, QuantitySheetRow } from "../../../api/contracts";
import { createQuantityRow } from "../../../../domain/quantitySheets";
import { usePurchaseCandidates } from "../../../api/husbandry";
import { hasRowContent, QUANTITY_ROWS_PER_PAGE } from "../quantitySheetEditorModel";
import type { QuantityRowHandle } from "../components/quantityEntry";

function empty(row: QuantitySheetRow) {
  return (
    !hasRowContent(row) &&
    !row.rawDateInput &&
    !row.addedType &&
    !row.removedType &&
    !row.notes &&
    !row.handler &&
    !row.purchase &&
    !row.transferInFromIacuc &&
    !row.transferOutToIacuc
  );
}
function linkFor(item: PurchaseCandidate) {
  const { sourceId, batchNo, receiptDate, expectedDate, version, quantity, verified } = item;
  return { sourceId, batchNo, receiptDate, expectedDate, version, quantity, verified };
}
function insert(rows: QuantitySheetRow[], month: string, item: PurchaseCandidate, count: number) {
  let index = rows.findIndex((row, i) => i > 0 && empty(row));
  if (index < 0) {
    index = rows.length;
    rows.push(...Array.from({ length: QUANTITY_ROWS_PER_PAGE }, () => createQuantityRow(month)));
  }
  const row = createQuantityRow(month);
  const day = item.expectedDate.startsWith(month) ? item.expectedDate : "";
  rows[index] = {
    ...row,
    id: "z-purchase-" + row.id,
    purchase: linkFor(item),
    date: day,
    rawDateInput: day,
    addedType: "购入",
    addedCount: count,
  };
}

export function prefillPurchases(
  rows: QuantitySheetRow[],
  month: string,
  items: PurchaseCandidate[],
  ignored: string[],
) {
  if (rows.some((r) => r.addedType === "购入" && !r.purchase)) return rows;
  const next = [...rows];
  for (const item of [...items].reverse()) {
    if (
      !item.auto ||
      !item.remaining ||
      ignored.includes(item.sourceId) ||
      next.some((r) => r.purchase?.sourceId === item.sourceId)
    )
      continue;
    insert(next, month, item, item.remaining);
  }
  return next.some((r, i) => r !== rows[i]) ? next : rows;
}

export function usePurchaseDraft(
  draft: QuantitySheet,
  setDraft: Dispatch<SetStateAction<QuantitySheet>>,
  rows: QuantitySheetRow[],
  setRows: Dispatch<SetStateAction<QuantitySheetRow[]>>,
  refs: RefObject<Array<QuantityRowHandle | null>>,
  enabled: boolean,
  exists: boolean,
) {
  const { id: sheetId, month, roomId } = draft;
  const code = draft.iacuc.trim().toUpperCase();
  const [iacuc, setIacuc] = useState(code);
  useEffect(() => {
    const timer = setTimeout(() => setIacuc(code), 300);
    return () => clearTimeout(timer);
  }, [code]);
  const active = enabled && Boolean(roomId && iacuc && code === iacuc && /^\d{4}-\d{2}$/.test(month));
  const query = usePurchaseCandidates({ sheetId, month, roomId, iacuc }, active);
  const data = active && query.isSuccess && query.isFetchedAfterMount ? query.data : undefined;
  const last = useRef<typeof data>(undefined);
  const ignored = draft.husbandry?.ignoredPurchases;
  useEffect(() => {
    if (!data || exists || last.current === data || !refs.current.length) return;
    last.current = data;
    const current = rows.map((r, i) => refs.current[i]?.getRow() ?? r);
    const next = prefillPurchases(current, month, data.items, ignored ?? []);
    if (next !== current) setRows(next);
  }, [rows, refs, data, ignored, exists, month, setRows]);

  function remember(sourceId: string, skip: boolean) {
    setDraft((current) => {
      const ids = new Set(current.husbandry?.ignoredPurchases);
      if (skip) ids.add(sourceId);
      else ids.delete(sourceId);
      return { ...current, husbandry: { ...current.husbandry, ignoredPurchases: [...ids] } };
    });
  }
  const [notice, setNotice] = useState("");
  function apply(item: PurchaseCandidate, attach: boolean) {
    const current = rows.map((r, i) => refs.current[i]?.getRow() ?? r);
    const left =
      (item.remaining ?? 0) -
      current.reduce((n, r) => n + (r.purchase?.sourceId === item.sourceId ? Number(r.addedCount) : 0), 0);
    if (left <= 0) {
      setNotice("本批次可分配数量已用完。分次入驻时，请先调整已带入的只数。");
      return;
    }
    if (attach) {
      const matches = current.filter(
        (r) =>
          !r.purchase &&
          r.addedType === "购入" &&
          r.addedCount &&
          r.addedCount <= left &&
          r.date >= item.receiptDate &&
          !r.transferSourceSheetId,
      );
      const same = matches.filter((r) => r.date === item.expectedDate);
      const choices = same.length ? same : matches;
      if (choices.length !== 1) {
        setNotice("未匹配到唯一的购入行，请核对日期和只数。");
        return;
      }
      const r = choices[0];
      current[current.indexOf(r)] = { ...r, purchase: linkFor(item) };
    } else insert(current, month, item, left);
    setNotice("");
    setRows(current);
    remember(item.sourceId, false);
  }
  function remove(index: number, keep: boolean) {
    const current = rows.map((r, i) => refs.current[i]?.getRow() ?? r);
    const row = current[index];
    if (!row.purchase) return;
    remember(row.purchase.sourceId, true);
    const next = { ...row, purchase: undefined };
    if (!keep) {
      next.addedCount = null;
      next.addedType = "";
      if (
        !next.removedCount &&
        next.animalCount == null &&
        next.cageCount == null &&
        !next.notes &&
        !next.handler &&
        index !== 0
      )
        current[index] = createQuantityRow(month);
      else current[index] = next;
    } else current[index] = next;
    setNotice("");
    setRows(current);
  }
  return { items: data?.items ?? [], apply, remove, notice, error: active && query.isError, refresh: query.refetch };
}
