export function defaultReimbursementFormNo(now: Date = new Date()): string {
  return `BXD1001${now.getFullYear()}**000***`;
}
