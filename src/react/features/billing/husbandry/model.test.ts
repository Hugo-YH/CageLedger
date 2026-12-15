import { describe, expect, it } from "vitest";
import type { HusbandryReport } from "../../../../contracts/husbandry";
import { count, coverage, namedGroups, overviewRows, trendPoints } from "./model";

const group = { name: "101", cages: 0, registered: null, derivedCages: null, missingCages: 0 };
const report: HusbandryReport = {
  period: "2026-07",
  asOf: "2026-07-31",
  today: "2026-08-01",
  undatedReceipts: 0,
  version: "one",
  pageSize: 50,
  options: { roomId: [], pi: [], iacuc: [], species: [] },
  sections: [
    {
      key: "overview",
      label: "设施运行总览",
      columns: [],
      total: 3,
      rows: [
        { period: "2026-07", facility: "all", recordedDays: 28, completeDays: 22, missingDays: 9 },
        {
          period: "2026-07",
          facility: "bioisland",
          recordedAvgCages: 15,
          cages: 18,
          recordedDays: 31,
          completeDays: 31,
          missingDays: 0,
        },
        { period: "2026-06", facility: "all", cages: 9 },
      ],
    },
  ],
  charts: {
    before: { cages: null, cageDays: null, recordedAvgCages: null, recordedMaxCages: null },
    derivedCages: null,
    conflicts: 0,
    rooms: [],
    species: [],
    islandSpecies: [],
    days: [
      { date: "2026-07-29", dateType: "", cages: null, derivedCages: null, missingCages: 2 },
      { date: "2026-07-30", dateType: "", cages: 0, derivedCages: 0, missingCages: 1 },
      { date: "2026-07-31", dateType: "周五、月末", cages: 18, derivedCages: 18, missingCages: 0 },
    ],
  },
};
describe("饲养运行总览", () => {
  it("只比较本期设施，部分登记不重复计入无登记天数", () => {
    const { total, facilities } = overviewRows(report);
    expect(facilities.map((row) => row.facility)).toEqual(["all", "bioisland"]);
    expect(coverage(total!)).toEqual({ complete: 22, partial: 6, empty: 3 });
  });
  it("保留缺报、零笼和周五月末重合的区别", () => {
    const points = trendPoints(report, [], false);
    expect(points.map((p) => [count(p.value), p.status])).toEqual([
      ["—", "无登记"],
      ["0", "部分登记"],
      ["18", "完整登记"],
    ]);
    expect(trendPoints(report, [], true)).toEqual([{ ...points[2], label: "07-31 周五、月末" }]);
  });
  it("按选定设施切换年报日均与月末存量", () => {
    const annual = { ...report, period: "2026" };
    const { months } = overviewRows(annual, "bioisland");
    expect(trendPoints(annual, months, false).map((p) => p.value)).toEqual([15]);
    expect(trendPoints(annual, months, true).map((p) => p.value)).toEqual([18]);
  });
  it("跨设施同名房间分别展示", () => {
    const rows = namedGroups(["生物岛", "珠江新城"].map((facilityName) => ({ ...group, facilityName })));
    expect(rows.map((row) => row.name)).toEqual(["生物岛 · 101", "珠江新城 · 101"]);
  });
});
