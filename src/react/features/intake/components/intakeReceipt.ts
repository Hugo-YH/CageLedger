import { defaultAnimalsPerCage, isDirectSampling } from "../../../../domain/intake";
import type { IntakeBatchListItem } from "../../../api/contracts";

export function validReceiptDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number(value.slice(0, 4)) > 0 &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function positive(value: number | null | undefined): value is number {
  return Number.isSafeInteger(value) && (value ?? 0) > 0;
}

export function arrivalDraft(item: IntakeBatchListItem) {
  const ongoing = item.receivedQuantity != null;
  if (isDirectSampling(item) || (!ongoing && item.confirmedCardCount > 0)) return null;
  const quantity = ongoing ? item.remainingQuantity : item.quantity;
  const cards = ongoing ? item.remainingCardCount : item.finalCardCount;
  if (!positive(quantity) || !positive(cards)) return null;
  return {
    ongoing,
    quantity,
    cards,
    perCage: positive(item.suggestedAnimalsPerCage)
      ? item.suggestedAnimalsPerCage
      : defaultAnimalsPerCage(item.species),
    actual: String(quantity),
  };
}

type ArrivalDraft = NonNullable<ReturnType<typeof arrivalDraft>>;

export function reviewArrival(draft: ArrivalDraft) {
  const actualQuantity = Number(draft.actual);
  if (!/^\d+$/.test(draft.actual) || !positive(actualQuantity) || actualQuantity > draft.quantity) {
    return { quantityError: `请输入 1 至 ${draft.quantity} 的整数` };
  }
  const remaining = draft.quantity - actualQuantity;
  return {
    note: remaining
      ? `确认后还剩 ${remaining} 只，下次需打印 ${Math.ceil(remaining / draft.perCage)} 张新码笼卡。请现场弃用本轮未用的纸卡。`
      : "确认后本批收齐。",
    arrival: draft.ongoing || remaining > 0 ? { actualQuantity } : undefined,
  };
}
