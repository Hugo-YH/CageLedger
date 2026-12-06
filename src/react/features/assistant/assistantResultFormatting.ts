import type {
  AssistantCell,
  AssistantFeeMetric,
  AssistantQueryResult,
  AssistantTarget,
} from "../../../contracts/assistant";
import { cageStatusLabels } from "../../../domain/cages";

export const yuan = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
export const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
export const feeMetrics: Array<{ key: AssistantFeeMetric; label: string }> = [
  { key: "grossAmount", label: "产生饲养费" },
  { key: "supportAmount", label: "单位支持" },
  { key: "payableAmount", label: "应缴饲养费" },
];
export const feeStatus = new Map([
  ["ready", "已核算"],
  ["partial", "部分金额缺失"],
  ["error", "数据异常"],
  ["no_record", "无记录"],
]);
export const feeSource = new Map([
  ["frozen", "结算账单快照"],
  ["live", "数量统计表重新核算"],
]);
const facilities = new Map([
  ["zhujiang", "珠江新城设施"],
  ["bioisland", "生物岛设施"],
]);
const slotStatuses = new Map(Object.entries(cageStatusLabels));

export function formatCell(dataset: string, column: AssistantQueryResult["columns"][number], value: AssistantCell) {
  if (value == null || value === "") return "未提供";
  if (column.type === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return column.type === "money" ? yuan.format(value) : number.format(value);
  if (typeof value === "string" && column.key.split(".").at(-1) === "facility") return facilities.get(value) ?? value;
  if (dataset === "slots" && column.key === "status" && typeof value === "string") {
    return slotStatuses.get(value) ?? value;
  }
  if (dataset === "feeding_fee_monthly" && typeof value === "string") {
    if (column.key === "status") return feeStatus.get(value) ?? value;
    if (column.key === "source") return feeSource.get(value) ?? value;
  }
  return String(value);
}

export function isExactRecordTarget(target: AssistantTarget) {
  return Boolean(
    (target.view === "cages" && target.roomId) ||
    (target.view === "workflow-center" && target.workflowId) ||
    (target.view === "billing-quantity-saved" && target.sheetId),
  );
}
