import { describe, expect, it } from "vitest";
import type { HusbandryReport } from "../../../../contracts/husbandry";
import { rankedLoad, share } from "./load";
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
  insights: { comparison: "", peak: "" },
  charts: {
    before: { cages: null, cageDays: null, recordedAvgCages: null, recordedMaxCages: null },
    derivedCages: null,
    conflicts: 0,
    rooms: [],
    species: [],
    islandSpecies: [],
    leadingGroups: [],
    leadingAnimalGroups: [],
    roomLoad: [],
    peakRooms: [],
    speciesLoad: [],
    days: [
      {
        date: "2026-07-29",
        animals: 6,
        missingAnimals: 0,
        dateType: "",
        cages: null,
        derivedCages: null,
        missingCages: 2,
      },
      { date: "2026-07-30", animals: 0, missingAnimals: 1, dateType: "", cages: 0, derivedCages: 0, missingCages: 1 },
      {
        date: "2026-07-31",
        animals: null,
        missingAnimals: 2,
        dateType: "周五、月末",
        cages: 18,
        derivedCages: 18,
        missingCages: 0,
      },
    ],
  },
};
describe("饲养运行总览", () => {
  it("只数与笼数的已知天数独立，月末登记只数包含未确认表", () => {
    const rows = trendPoints(report, [], false, true);
    expect(rows.map((item) => [item.value, item.status])).toEqual([
      [6, "完整登记"],
      [0, "部分登记"],
      [null, "无登记"],
    ]);
    expect(rows.every((row) => row.derived === undefined)).toBe(true);
    const annual = { ...report, period: "2026" };
    const month = {
      period: "2026-07",
      calendarDays: 31,
      animalCompleteDays: 26,
      animalRecordedDays: 30,
      recordedAvgAnimals: 7,
      registered: 9,
      animals: 4,
    };
    expect(coverage(month, true)).toEqual({ complete: 26, partial: 4, empty: 1 });
    expect(trendPoints(annual, [month], false, true)[0]).toMatchObject({
      value: 7,
      status: "完整 26 天，部分 4 天，未登记 1 天",
    });
    expect(trendPoints(annual, [month], true, true)[0].value).toBe(9);
  });
  it("服务量切换分母并分别取前五，不把空值当 0 或用前五之和做占比", () => {
    const groups = Array.from({ length: 6 }, (_, i) => ({
      name: "房间" + i,
      facilityName: "甲",
      roomId: "R" + i,
      species: "",
      cageDays: 10 - i,
      animalDays: i ? i * 10 : null,
      sheetCount: 1,
    }));
    const charts = {
      ...report.charts,
      roomLoad: groups,
      leadingGroups: [{ pi: "甲、乙", cageDays: 10, animalDays: null, iacucCount: 1 }],
      leadingAnimalGroups: [{ pi: "丙", cageDays: null, animalDays: 20, iacucCount: 1 }],
    };
    const cages = rankedLoad(charts, "roomId", false);
    expect(cages).toHaveLength(5);
    expect(cages[0]).toMatchObject({ filter: "R0", value: 10 });
    expect(rankedLoad(charts, "roomId", true)[0]).toMatchObject({ filter: "R5", value: 50 });
    expect(rankedLoad(charts, "pi", false)[0].filter).toBe("甲、乙");
    expect(rankedLoad(charts, "pi", true)[0].filter).toBe("丙");
    expect(share(cages[0].value, 45)).toBeCloseTo(22.222);
    expect(share(0, 10)).toBe(0);
    expect(share(0, 0)).toBeNull();
    expect(share(0, null)).toBeNull();
  });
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
