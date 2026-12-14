import type { BillingWorkflow, BillingWorkflowAttachment, WorkflowScanSource } from "../../../api/workflows";
import { formatPersonNames } from "../../../../domain/personNames";
import { formatSettlementTotal } from "../../../../domain/settlementAmount";

export interface WorkflowScanUploadProps {
  attachments: BillingWorkflowAttachment[];
  readOnly: boolean;
  requireReplacement: boolean;
  onDelete: (attachment: BillingWorkflowAttachment) => Promise<void>;
  label: string;
  disabled: boolean;
  id?: string;
  pending: boolean;
  uploadError: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onUpload: (source: WorkflowScanSource) => Promise<BillingWorkflowAttachment | undefined>;
}

export function scanFileName(
  target: BillingWorkflow,
  kind: BillingWorkflowAttachment["kind"],
  source: WorkflowScanSource,
  forms: { amount?: number }[] | undefined = target.reimbursementForms,
) {
  const file = Array.isArray(source) ? source[0] : source;
  const pi = (formatPersonNames(target.pi) || "未命名").replace(/[<>:"/\\|?*]/g, "_");
  const group = pi.endsWith("课题组") ? pi : `${pi}课题组`;
  const month = `${target.month.replace("-", "年")}月`;
  const extension = file.name.slice(file.name.lastIndexOf("."));
  if (kind === "settlement") {
    const title = target.sourceType === "pi_merged_technical_service" ? "技术服务费结算单" : "实验动物饲养费核算汇总表";
    return `${group}-${title}-${month}${extension}`;
  }
  const amounts = (forms ?? []).map((entry) => entry.amount).filter((amount) => typeof amount === "number");
  const amount = amounts.length ? amounts.reduce((total, amount) => total + amount, 0) : target.totalAmount;
  return `${group}-日常报销单-${month}-${formatSettlementTotal(amount)}元${extension}`;
}

// A narrow window and touch support also occur on desktop computers.
// Keep the phone's multi-page picker mounted through rotation.
export function isWorkflowPhone() {
  if (typeof navigator === "undefined") return false;
  const { userAgent, userAgentData } = navigator as Navigator & { userAgentData?: { mobile: boolean } };
  if (/iPad|iPod|Tablet/i.test(userAgent)) return false;
  return userAgentData?.mobile === true || /iPhone|Windows Phone|(?:Android|HarmonyOS).*Mobile/i.test(userAgent);
}

export function workflowScanUploadHelp() {
  return isWorkflowPhone()
    ? "支持单份 PDF 或最多 20 张 JPEG、PNG、HEIC、HEIF、WebP 照片，合计不超过 30 MiB。单张照片不超过 3200 万像素。"
    : "支持 PDF、JPEG、PNG，单个附件不超过 30 MiB。图片上传后会转换为 PDF。";
}

export function scanBytes(files: File[]) {
  return files.reduce((sum, file) => sum + file.size, 0);
}

const photoTypes: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/webp": ".webp",
};
const photoExtensions = [".jpeg", ...Object.values(photoTypes)];
export const acceptedScanFiles = [".pdf", ...photoExtensions, "application/pdf", ...Object.keys(photoTypes)].join(",");
export const maxPages = 20;
const maxBytes = 30 * 1024 * 1024;

// Some mobile camera pickers return a name like "image" with only a MIME type.
export function normalizePhotoName(file: File) {
  const extension = photoTypes[file.type];
  if (!extension || file.name.includes(".")) return file;
  return new File([file], (file.name || "照片") + extension, { type: file.type, lastModified: file.lastModified });
}

export function isPdf(file: File) {
  return /\.pdf$/i.test(file.name);
}

export function validateScanBatch(files: File[]) {
  if (files.length > maxPages) return "最多合并 20 张照片。";
  if (files.some((file) => !file.size)) return "不能上传空文件，请重新选择。";
  if (scanBytes(files) > maxBytes) return "文件合计超过 30 MiB，请减少页数或缩小照片。";
  if (files.some(isPdf)) return files.length === 1 ? "" : "PDF 请单独选择，不能与照片合并。";
  if (files.some((file) => !photoExtensions.some((ext) => file.name.toLowerCase().endsWith(ext)))) {
    return "请选择 JPEG、PNG、HEIC、HEIF 或 WebP 照片。";
  }
  return "";
}
