import type { CageRoom } from "../contracts/infrastructure";

const roomNameCollator = new Intl.Collator("zh-CN", { numeric: true });

export function sortRoomsByName(rooms: readonly CageRoom[]) {
  return [...rooms].sort(
    (left, right) => roomNameCollator.compare(left.name, right.name) || left.id.localeCompare(right.id),
  );
}
