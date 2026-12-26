import { useLayoutEffect } from "react";
import type { IntakeRecognitionImageInput } from "../../../api/contracts";

export type LocalImage = IntakeRecognitionImageInput & {
  size: number;
  key: string;
  source: IntakeRecognitionImageInput;
};

// The draft and both views (including a dialog exiting via ModalPresence)
// share one URL. Only the existing upload registry needs the original File.
const previews = new WeakMap<IntakeRecognitionImageInput, { owners: number }>();

export function readPreview(file: File) {
  return new Promise<string | null>((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error("图片读取失败，请重试。"));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else if (reader.result?.byteLength === file.size) resolve(null);
      else fail();
    };
    reader.onerror = reader.onabort = fail;
    // Keep the full readability check before allowing save, but don't encode
    // or retain a second, Base64-expanded copy of a large original.
    if (
      file.size >= 1024 ** 2 &&
      typeof URL.createObjectURL === "function" &&
      typeof URL.revokeObjectURL === "function"
    )
      reader.readAsArrayBuffer(file);
    else reader.readAsDataURL(file);
  });
}

export function createLocalImage(file: File, preview: string | null): LocalImage {
  const key = crypto.randomUUID();
  const source = Object.freeze({ name: file.name || "粘贴的图片", dataUrl: preview ?? URL.createObjectURL(file) });
  const image = { ...source, source, size: file.size, key };
  if (preview === null) {
    const lease = { owners: 1 };
    previews.set(source, lease);
    previews.set(image, lease);
  }
  return image;
}

export function releasePreview(image: IntakeRecognitionImageInput) {
  const preview = previews.get(image);
  if (preview && --preview.owners === 0) URL.revokeObjectURL(image.dataUrl);
}

export function useIntakeImagePreviews(images: IntakeRecognitionImageInput[]) {
  useLayoutEffect(() => {
    for (const image of images) {
      const preview = previews.get(image);
      if (preview) preview.owners += 1;
    }
    return () => images.forEach(releasePreview);
  }, [images]);
}
