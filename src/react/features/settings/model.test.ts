import { describe, expect, it } from "vitest";
import { generateAxisSlotCodes } from "./model";

describe("rack axis labels", () => {
  it("puts letters first when letter rows intersect numeric columns", () => {
    const result = generateAxisSlotCodes({ rows: 4, cols: 4 }, { rowLabels: "ABCD", colLabels: "1234", order: "auto" });
    expect(result.codes).toMatchObject({ "1:1": "A1", "1:4": "A4", "2:1": "B1", "4:4": "D4" });
    expect(result.preview).toEqual({ first: "A1", last: "D4" });
  });

  it("keeps descending row labels and irregular column labels in physical order", () => {
    const result = generateAxisSlotCodes({ rows: 4, cols: 4 }, { rowLabels: "6543", colLabels: "HIGK", order: "auto" });
    expect(result.codes).toMatchObject({ "1:1": "H6", "1:3": "G6", "3:2": "I4", "4:4": "K3" });
    expect(result.preview).toEqual({ first: "H6", last: "K3" });
  });

  it("keeps separated multi-character labels and accepts either explicit concatenation order", () => {
    const size = { rows: 2, cols: 2 };
    const draft = { rowLabels: "AB CD", colLabels: "07，10" };
    expect(generateAxisSlotCodes(size, { ...draft, order: "col-row" }).preview).toEqual({
      first: "07AB",
      last: "10CD",
    });
    expect(generateAxisSlotCodes(size, { ...draft, order: "row-col" }).preview).toEqual({
      first: "AB07",
      last: "CD10",
    });
  });

  it("rejects missing, repeated and ambiguous combinations before saving", () => {
    const size = { rows: 2, cols: 2 };
    expect(generateAxisSlotCodes(size, { rowLabels: "6543", colLabels: "HH", order: "auto" })).toEqual({
      rowError: "需要 2 个标签，已输入 4 个",
      colError: "同一方向的标签不能重复",
    });
    expect(generateAxisSlotCodes(size, { rowLabels: "1 11", colLabels: "A A1", order: "col-row" })).toEqual({
      codeError: "组合后出现重复编号「A11」，请调整标签或拼接顺序",
    });
  });
});
