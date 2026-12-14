import { describe, expect, it } from "vitest";
import type { PurchaseCandidate } from "../../../../contracts/husbandry";
import { createQuantitySheet } from "../../../../domain/quantitySheets";
import { makeEditorRows } from "../quantitySheetEditorModel";
import { prefillPurchases } from "./usePurchaseDraft";

const month = "2027-01";
const source: PurchaseCandidate = {
  sourceId: "single",
  batchNo: "8013",
  receiptDate: "2027-01-06",
  expectedDate: "2027-01-11",
  version: "v1",
  verified: false,
  quantity: 30,
  remaining: 30,
  auto: true,
  future: false,
  ambiguous: false,
  multiple: false,
  issue: "实收数量待核",
};
function blank() {
  return makeEditorRows(createQuantitySheet(month));
}
describe("received purchase suggestions", () => {
  it("protects opening, partially edited cells and manual corrections on repeat loads", () => {
    const rows = blank();
    rows[0].animalCount = 0;
    rows[1].rawDateInput = "1.";
    rows[2].cageCount = 0;
    rows[3].notes = "等待核对";
    const inserted = prefillPurchases(rows, month, [source], []);
    expect(inserted.slice(0, 4)).toEqual(rows.slice(0, 4));
    expect(inserted[4]).toMatchObject({
      date: "2027-01-11",
      addedCount: 30,
      addedType: "购入",
      purchase: { sourceId: "single", verified: false },
    });
    inserted[4].addedCount = 28;
    const repeated = prefillPurchases(inserted, month, [source], []);
    expect(repeated).toBe(inserted);
    expect(repeated[4].addedCount).toBe(28);
  });
  it("keeps batches separate, skips ignored and future receipts, and leaves existing purchases alone", () => {
    const rows = blank();
    const more = { ...source, sourceId: "two" };
    const picked = prefillPurchases(
      rows,
      month,
      [source, more, { ...source, sourceId: "later", future: true, auto: false }],
      [],
    );
    expect(picked.filter((r) => r.purchase)).toHaveLength(2);
    expect(prefillPurchases(rows, month, [source], ["single"])).toBe(rows);
    rows[1].addedType = "购入";
    rows[1].addedCount = 24;
    expect(prefillPurchases(rows, month, [source], [])).toBe(rows);
  });
  it("adds a full page for overflow without rewriting a single occupied slot", () => {
    const rows = blank().map((r) => ({ ...r, cageCount: 1 }));
    const result = prefillPurchases(rows, month, [source], []);
    expect(result).toHaveLength(62);
    expect(result.slice(0, 31)).toEqual(rows);
    expect(result[31].purchase?.sourceId).toBe(source.sourceId);
  });
});
