const amountFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Presentation only. Billing totals, export values and filter keys use the original number. */
export function formatAmount(value: number) {
  return amountFormat.format(value);
}

export function formatMoney(value: number | string | undefined) {
  return `¥${formatAmount(Number(value || 0))}`;
}
