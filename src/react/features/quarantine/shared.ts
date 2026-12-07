import { createClientId } from "../../../domain/id";
import { speciesLabel } from "../../../domain/intake";
import { tagColors } from "../../../theme/visual-system.mjs";
import type {
  QuarantineMethod,
  QuarantineReceiptDateSource,
  QuarantineResult,
  QuarantineSource,
  QuarantineTest,
} from "../../../contracts/quarantine";
export const methodLabels: Record<QuarantineMethod, string> = {
  parasite: "寄生虫检测",
  elisa_mouse: "ELISA检测（小鼠）",
  elisa_rat: "ELISA检测（大鼠）",
  pcr: "PCR检测",
};

export function quarantineStatusColor(status?: string) {
  if (status === "待检疫") return tagColors.status.warning;
  if (status === "检疫中") return tagColors.status.processing;
  if (status === "已检疫") return tagColors.status.success;
  return tagColors.status.default;
}

export function quarantineTestStateColor(state: QuarantineTest["state"]) {
  return state === "issued"
    ? tagColors.status.success
    : state === "draft"
      ? tagColors.status.processing
      : tagColors.status.default;
}
export const resultOptions: { value: QuarantineResult; label: string }[] = [
  { value: "", label: "/" },
  { value: "negative", label: "-" },
  { value: "positive", label: "＋" },
  { value: "suspect", label: "±" },
  { value: "not_tested", label: "未检测" },
];
export function id() {
  return createClientId();
}
export function intakeSource(item: Omit<QuarantineSource, "intakeId"> & { receiptDate?: string }): QuarantineSource {
  return { ...item, id: id(), intakeId: item.id, intakeDate: item.receiptDate ?? item.intakeDate };
}
export function quarantineReceiptDate(date: string, source?: QuarantineReceiptDateSource) {
  if (!date) return "未记录接收日期";
  if (source === "actual") return date;
  if (source === "original") return `${date}（原记录，实收未记）`;
  return `${date}（历史记录）`;
}
export function sourceLabel(s: QuarantineSource) {
  return [
    s.supplier,
    s.pi,
    s.owner,
    speciesLabel(s.species),
    s.strainStandard || s.strainRaw,
    s.manual ? s.intakeDate : quarantineReceiptDate(s.intakeDate, s.receiptDateSource),
    s.manual ? "手工来源" : "",
  ]
    .filter(Boolean)
    .join(" / ");
}
export function emptyTest(batchId: string, method: QuarantineMethod, names: string[]): QuarantineTest {
  return {
    id: id(),
    reportFormVersion: 2,
    reportMaterial: method.startsWith("elisa") ? "血清" : method === "parasite" ? "皮毛、肠内容物" : "粪便",
    reportSpecimenState: method.startsWith("elisa") ? "液体" : "固体",
    batchId,
    method,
    samplingDate: "",
    testDate: "",
    conclusion: "",
    notes: "",
    samples: [],
    projects: names.map((name) => ({
      id: id(),
      name,
      kit: "",
      lot: "",
      sampleIds: [],
      results: {},
      wells: {},
      nc: "",
      pc: "",
    })),
    state: "draft",
    updatedAt: "",
    retestOf: "",
    correctionOf: "",
  };
}

export const reportResultOptions = resultOptions.filter((o) => o.value !== "not_tested");
export const resultLegend = "注：“-”代表阴性，“＋”代表阳性，“±”代表可疑，“/”代表空白。";
export function resultSymbol(value: QuarantineResult) {
  return resultOptions.find((o) => o.value === value)?.label ?? "/";
}

export function reportSections(method: QuarantineTest["method"]) {
  const sample = method === "parasite" ? 2 : method === "pcr" ? 4 : 3;
  return { sample, pictures: sample + 1, results: sample + 2 };
}
