import type { CageRack, CageRoom, CageSlot } from "../../api/contracts";
import { createClientId } from "../../../domain/id";

export type RoomDraft = CageRoom & {
  billingProfileConfigured?: boolean;
  billingProfileConfirmed?: boolean;
  rackCount?: number;
};

export type RackNumberingDraft = {
  slotNumberStart?: number;
  manualCodes?: Record<string, string>;
};

export type RackAxisNumberingDraft = {
  rowLabels: string;
  colLabels: string;
  order: "auto" | "col-row" | "row-col";
};

type AxisSlotCodes = {
  rowError?: string;
  colError?: string;
  codeError?: string;
  codes?: Record<string, string>;
  preview?: { first: string; last: string };
};

export function newRoomDraft(): RoomDraft {
  return {
    id: `room-${createClientId()}`,
    name: "",
    area: "",
    roomManager: "",
    facility: "zhujiang",
    defaultSpecies: "mouse",
    defaultBillingItem: "mouse_standard",
    defaultCustomerType: "internal",
    defaultAnimalCount: 1,
    billingProfileConfigured: false,
    billingProfileConfirmed: false,
    rackCount: 0,
  };
}

export function newRackDraft(room: CageRoom, racks: CageRack[]): CageRack {
  const indexes = racks.filter((rack) => rack.roomId === room.id).map((rack) => rack.index);
  const index = indexes.length ? Math.max(...indexes) + 1 : 1;
  return {
    id: `rack-${createClientId()}`,
    roomId: room.id,
    name: `${room.name} ${String(index).padStart(2, "0")} 号笼架`,
    index,
    rows: 6,
    cols: 10,
  };
}

export function validRackSize({ rows, cols }: Pick<CageRack, "rows" | "cols">) {
  return [rows, cols, rows * cols].every((value) => Number.isSafeInteger(value) && value >= 1);
}

function readAxisLabels(value: string, count: number) {
  const text = value.trim();
  if (count > 1 && /^[A-Za-z0-9]+$/.test(text)) return Array.from(text);
  return text.split(/[\s,，、;；]+/).filter(Boolean);
}

function axisLabelError(labels: string[], count: number) {
  if (labels.length !== count) return `需要 ${count} 个标签，已输入 ${labels.length} 个`;
  if (new Set(labels).size !== labels.length) return "同一方向的标签不能重复";
  return undefined;
}

export function generateAxisSlotCodes(
  size: Pick<CageRack, "rows" | "cols">,
  draft: RackAxisNumberingDraft,
): AxisSlotCodes {
  if (!validRackSize(size)) return {};
  const rows = readAxisLabels(draft.rowLabels, size.rows);
  const columns = readAxisLabels(draft.colLabels, size.cols);
  const rowError = axisLabelError(rows, size.rows);
  const colError = axisLabelError(columns, size.cols);
  if (rowError || colError) return { rowError, colError };
  const rowFirst =
    draft.order === "row-col" ||
    (draft.order === "auto" &&
      rows.every((label) => /^[A-Za-z]+$/.test(label)) &&
      columns.every((label) => /^[0-9]+$/.test(label)));
  const codes: Record<string, string> = {};
  const used = new Set<string>();
  for (const [row, rowLabel] of rows.entries()) {
    for (const [col, colLabel] of columns.entries()) {
      const code = rowFirst ? rowLabel + colLabel : colLabel + rowLabel;
      if (used.has(code)) return { codeError: `组合后出现重复编号「${code}」，请调整标签或拼接顺序` };
      used.add(code);
      codes[slotKey({ row: row + 1, col: col + 1 })] = code;
    }
  }
  return {
    codes,
    preview: { first: codes[slotKey({ row: 1, col: 1 })], last: codes[slotKey({ row: size.rows, col: size.cols })] },
  };
}

export function generateSlots(
  rack: CageRack,
  existing: CageSlot[] = [],
  manualCodes: Record<string, string> = {},
): CageSlot[] {
  if (!validRackSize(rack)) throw new Error("笼架行数和列数必须为正整数");
  const byPosition = new Map(existing.map((slot) => [slotKey(slot), slot]));
  let nextNumber: bigint | undefined;
  const start = rack.slotNumberStart;
  if (start !== undefined) {
    if (!Number.isSafeInteger(start) || start < 1) throw new Error("笼位起始序号必须为有效正整数");
    nextNumber = BigInt(start);
    for (const { code } of existing) {
      const digits = typeof code === "string" ? code.trim() : "";
      if (!/^[0-9]+$/.test(digits)) continue;
      const number = BigInt(digits);
      if (number >= nextNumber) nextNumber = number + 1n;
    }
  }
  const slots: CageSlot[] = [];
  for (let row = 1; row <= rack.rows; row += 1) {
    for (let col = 1; col <= rack.cols; col += 1) {
      const key = slotKey({ row, col });
      const saved = byPosition.get(key);
      if (saved) {
        slots.push(saved);
        continue;
      }
      const slot: CageSlot = { id: `slot-${rack.id}-${row}-${col}`, rackId: rack.id, row, col, status: "empty" };
      if (rack.slotNumbering === "manual") {
        slot.code = manualCodes[key]?.trim() ?? "";
      } else if (nextNumber !== undefined) {
        slot.code = String(nextNumber);
        nextNumber += 1n;
      }
      slots.push(slot);
    }
  }
  return slots;
}

export function checkManualSlotCodes(slots: CageSlot[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  let missingCount = 0;
  for (const slot of slots) {
    const code = slot.code?.trim();
    if (!code) missingCount += 1;
    else if (seen.has(code)) duplicates.add(code);
    else seen.add(code);
  }
  return { missingCount, duplicates };
}

export function slotKey(slot: Pick<CageSlot, "row" | "col">) {
  return `${slot.row}:${slot.col}`;
}

export function facilityLabel(value?: string) {
  return value === "bioisland" ? "生物岛设施" : "珠江新城设施";
}
