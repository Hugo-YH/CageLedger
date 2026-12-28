import type { CageMonthFilters, ReportRoom } from "../../../../contracts/husbandry";

export function previousMonth(now = new Date()) {
  const local = new Date(now.getTime() + 8 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

export function roomChoices(rooms: ReportRoom[], facilities: string[]) {
  return rooms.filter((room) => !facilities.length || facilities.includes(room.facility));
}

export function selectFacilities(filters: CageMonthFilters, facilities: string[], rooms: ReportRoom[]) {
  const available = new Set(roomChoices(rooms, facilities).map((r) => r.id));
  return { ...filters, facilities, roomIds: filters.roomIds.filter((id) => available.has(id)) };
}

export function count(value: number | null) {
  return value == null ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
}

export function shareLabel(share: number | null) {
  if (share == null) return "—";
  if (share > 0 && share < 0.001) return "<0.1%";
  if (share > 0.999 && share < 1) return ">99.9%";
  return (share * 100).toFixed(1) + "%";
}

export function principalName(pi: string) {
  return pi || "负责人待核对";
}

export function protocolName(iacuc: string) {
  return iacuc || "伦理编号待核对";
}
