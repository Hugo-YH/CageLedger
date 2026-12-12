import type { UploadFile } from "antd";

export interface ScreenshotProps {
  canAdd: boolean;
  canRemove: boolean;
  files: UploadFile[];
  formItem?: boolean;
  onError: (message: string) => void;
  onFiles: (files: UploadFile[]) => void;
}

export const screenshotLimit = 5;
export const screenshotTypes = ["image/png", "image/jpeg", "image/webp"];
export const screenshotMessage = "截图仅支持 PNG、JPEG、WebP，单张不得超过 10 MiB。";

export function validScreenshot(file: File) {
  return screenshotTypes.includes(file.type) && file.size <= 10 * 1024 * 1024;
}

export function localScreenshot(file: File): UploadFile {
  const uid = crypto.randomUUID();
  // Chromium may already expose a read-only lastModifiedDate getter.
  if (!("lastModifiedDate" in file))
    Object.defineProperty(file, "lastModifiedDate", { value: new Date(file.lastModified) });

  return {
    uid,
    name: file.name,
    type: file.type,
    size: file.size,
    originFileObj: Object.assign(file, { uid }) as UploadFile["originFileObj"],
  };
}
