import type { BillingWorkflowAttachment, WorkflowScanSource } from "../../../api/workflows";

export interface WorkflowScanUploadProps {
  attachment: BillingWorkflowAttachment | null;
  label: string;
  disabled: boolean;
  id?: string;
  pending: boolean;
  uploadError: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onUpload: (source: WorkflowScanSource) => Promise<BillingWorkflowAttachment | undefined>;
}

// A narrow window and touch support also occur on desktop computers.
// Keep the same picker through rotation and only offer capture on phones.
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

export function validateScanBatch(files: File[], camera: boolean) {
  if (files.length > maxPages) return "最多合并 20 张照片。";
  if (files.some((file) => !file.size)) return "不能上传空文件，请重新选择。";
  if (scanBytes(files) > maxBytes) return "文件合计超过 30 MiB，请减少页数或缩小照片。";
  if (files.some(isPdf)) return files.length === 1 && !camera ? "" : "PDF 请单独选择，不能与照片合并。";
  if (files.some((file) => !photoExtensions.some((ext) => file.name.toLowerCase().endsWith(ext)))) {
    return "请选择 JPEG、PNG、HEIC、HEIF 或 WebP 照片。";
  }
  return "";
}
