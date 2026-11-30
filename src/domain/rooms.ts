import type { CageRoom } from "../contracts/infrastructure";

const roomNameCollator = new Intl.Collator("zh-CN", { numeric: true });

export function sortRoomsByName(rooms: readonly CageRoom[]) {
  return rooms
    .map((room) => ({ room, number: room.name.trimEnd().match(/[0-9０-９]+$/u)?.[0] ?? "" }))
    .sort(
      (left, right) =>
        roomNameCollator.compare(left.number, right.number) ||
        roomNameCollator.compare(left.room.name, right.room.name) ||
        left.room.id.localeCompare(right.room.id),
    )
    .map(({ room }) => room);
}
