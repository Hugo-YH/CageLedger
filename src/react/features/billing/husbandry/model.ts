import type { CageMonthFilters, ProtocolCages, ReportRoom, RoomCages } from "../../../../contracts/husbandry";

export function previousMonth(now = new Date()) {
  const local = new Date(now.getTime() + 8 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

export function roomChoices(rooms: ReportRoom[], facilities: string[]) {
  return rooms.filter((room) => !facilities.length || facilities.includes(room.facility));
}

type RoomCount = Pick<RoomCages, "id" | "name" | "displayName" | "area" | "facility" | "closing">;

export function principalRooms(protocols: Pick<ProtocolCages, "rooms">[]) {
  const totals = new Map<string, RoomCount>();
  for (const protocol of protocols) {
    for (const { id, name, displayName, area, facility, closing } of protocol.rooms ?? []) {
      const room = totals.get(id);
      if (!room) totals.set(id, { id, name, displayName, area, facility, closing });
      else if (closing != null) room.closing = (room.closing ?? 0) + closing;
    }
  }
  return [...totals.values()].sort((a, b) => (b.closing ?? -1) - (a.closing ?? -1));
}

export function roomArea(room: RoomCount) {
  if (room.facility === "bioisland") return "生物岛";
  const area = room.area.trim();
  if (area === "保种" || area === "实验") return area + "区";
  return area || "区域待核对";
}

const areaOrder = ["保种区", "实验区", "生物岛"];

export function groupRooms(rooms: RoomCount[]) {
  const groups = new Map<string, RoomCount[]>();
  for (const room of rooms) {
    const area = roomArea(room);
    const group = groups.get(area);
    if (group) group.push(room);
    else groups.set(area, [room]);
  }
  const rank = (area: string) => (areaOrder.includes(area) ? areaOrder.indexOf(area) : areaOrder.length);
  return [...groups].sort(([a], [b]) => rank(a) - rank(b));
}

export function selectFacilities(filters: CageMonthFilters, facilities: string[], rooms: ReportRoom[]) {
  const available = new Set(roomChoices(rooms, facilities).map((r) => r.id));
  return { ...filters, facilities, roomIds: filters.roomIds.filter((id) => available.has(id)) };
}

const counts = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

export function count(value: number | null) {
  return value == null ? "—" : counts.format(value);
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

export type BalanceUnit = "笼" | "只";

export function movementTotal(values: (number | null)[]) {
  return values.reduce<number | null>((sum, value) => (value == null ? sum : (sum ?? 0) + value), null);
}

export function cageChange({
  opening,
  closing,
  closingComplete,
}: Pick<ProtocolCages, "opening" | "closing" | "closingComplete">) {
  const difference = closingComplete && opening != null && closing != null ? closing - opening : null;
  const rate = difference != null && opening ? difference / opening : null;
  return { difference, rate };
}

export function changeLabel(value: number | null, rate = false) {
  if (value == null) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  const size = Math.abs(value);
  if (!rate) return sign + count(size);
  return sign + (size > 0 && size < 0.001 ? "<0.1" : (size * 100).toFixed(1)) + "%";
}

export function dailyRows(protocol: Pick<ProtocolCages, "days" | "animals" | "added" | "removed">) {
  return protocol.days.map((cages, index) => ({
    day: index + 1,
    cages,
    animals: protocol.animals.days[index],
    added: protocol.added[index],
    removed: protocol.removed[index],
  }));
}
