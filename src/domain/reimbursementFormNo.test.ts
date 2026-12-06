import { describe, expect, it } from "vitest";

import { defaultReimbursementFormNo } from "./reimbursementFormNo";

describe("defaultReimbursementFormNo", () => {
  it("只带入当前年份，月份和流水号使用星号占位", () => {
    expect(defaultReimbursementFormNo(new Date(2026, 11, 31))).toBe("BXD10012026**000***");
    expect(defaultReimbursementFormNo(new Date(2027, 0, 1))).toBe("BXD10012027**000***");
  });
});
