import type { HusbandryCharts } from "../../../../contracts/husbandry";

export const scopes = { roomId: "饲养间", species: "动物种类", pi: "课题组" };
export const sections = { roomId: "rooms", species: "species", pi: "support" };
export type Scope = keyof typeof scopes;
export type Drill = (key: Scope, value: string) => void;

export function rankedLoad(charts: HusbandryCharts, scope: Scope, animals: boolean) {
  const rows =
    scope === "pi"
      ? (animals ? charts.leadingAnimalGroups : charts.leadingGroups).map((item) => ({
          ...item,
          name: item.pi || "负责人待核",
          filter: item.pi,
          context: "",
        }))
      : (scope === "roomId" ? charts.roomLoad : charts.speciesLoad).map((item) => ({
          ...item,
          filter: item[scope],
          context: item.facilityName,
        }));
  const key = animals ? "animalDays" : "cageDays";
  return rows
    .flatMap((item) => (item[key] == null ? [] : [{ ...item, value: item[key] }]))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "zh-CN"))
    .slice(0, 5);
}

export function share(value: number, total: number | null) {
  return total != null && total > 0 ? (100 * value) / total : null;
}
