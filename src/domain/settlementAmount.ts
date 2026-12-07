export function formatSettlementTotal(amount: number): string {
  const cents = amount * 100;
  // Match Python's tie-to-even formatting only when the half cent is exact in binary.
  if (Math.abs(cents % 1) === 0.5 && Number.isInteger(amount * 8)) {
    const lower = Math.floor(cents);
    return ((lower + Math.abs(lower % 2)) / 100).toFixed(2);
  }
  return amount.toFixed(2);
}
