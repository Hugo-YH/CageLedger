import type { ClosingGroup, HusbandryReport, ReportRow } from "../../../../contracts/husbandry";

export const count = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("zh-CN"));
export function numberOf(row: ReportRow, key: string) {
  const value = row[key];
  return typeof value === "number" ? value : null;
}

export function coverage(row: ReportRow, animals = false) {
  const complete = Number(animals ? row.animalCompleteDays : row.completeDays);
  const recorded = Number(animals ? row.animalRecordedDays : row.recordedDays);
  const days = Number(row.calendarDays ?? Number(row.missingDays) + Number(row.completeDays));
  return { complete, partial: recorded - complete, empty: days - recorded };
}

export function overviewRows(report: HusbandryReport, facility?: string) {
  const rows = report.sections.find((s) => s.key === "overview")?.rows ?? [];
  const scope = facility || "all";
  const facilities = rows.filter((r) => r.period === report.period);
  return {
    facilities,
    total: facilities.find((r) => r.facility === scope),
    months: rows.filter((r) => r.facility === scope && String(r.period).length === 7),
  };
}

export type TrendPoint = {
  label: string;
  slot: string;
  status: string;
  value: number | null;
  derived?: number | null;
};
export function trendPoints(
  report: HusbandryReport,
  months: ReportRow[],
  secondary: boolean,
  animals = false,
): TrendPoint[] {
  if (report.period.length === 4) {
    return months.map((row) => {
      const slot = String(Number(String(row.period).slice(-2)));
      const { complete, partial, empty } = coverage(row, animals);
      return {
        slot,
        label: slot + "月",
        status: "完整 " + complete + " 天，部分 " + partial + " 天，未登记 " + empty + " 天",
        value: numberOf(
          row,
          animals ? (secondary ? "registered" : "recordedAvgAnimals") : secondary ? "cages" : "recordedAvgCages",
        ),
      };
    });
  }
  return report.charts.days
    .filter((day) => !secondary || day.dateType)
    .map((day) => {
      const value = animals ? day.animals : day.cages;
      const missing = animals ? day.missingAnimals : day.missingCages;
      return {
        slot: String(Number(day.date.slice(-2))),
        label: day.date.slice(5) + (secondary ? " " + day.dateType : ""),
        value,
        derived: animals ? undefined : day.derivedCages,
        status: value == null ? "无登记" : missing ? "部分登记" : "完整登记",
      };
    });
}

export function namedGroups(rows: ClosingGroup[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.name)) duplicates.add(row.name);
    seen.add(row.name);
  }
  return rows.map((row) => ({
    ...row,
    name: duplicates.has(row.name) ? row.facilityName + " · " + row.name : row.name,
  }));
}
