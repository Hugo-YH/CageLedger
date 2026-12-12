import { UploadOutlined } from "@ant-design/icons";
import { Button, Card, ImageUploader, ImageViewer, SafeArea, Tag, type ImageUploadItem } from "antd-mobile";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { syncNativeField } from "../../../components/ui/mobileFieldAttributes";
import { activateMobilePanel } from "../../../components/ui/mobileOverlayFocus";
import { QuantityFieldError } from "./QuantityFieldError";
import { quantityValidationProps } from "../quantityValidation";
import type { QuantitySheetValidationIssue } from "../../../../domain/quantitySheets";

const target = { field: "paperAttachment" } as const;
function localItem(file: File): ImageUploadItem {
  // The service accepts an ordered multipart batch only at save time. The
  // uploader stores file handles, never a separate remote upload or data URI.
  return { url: file.name, extra: file };
}

export function QuantityMobilePaper({
  saved,
  files,
  disabled,
  accept,
  error,
  issues,
  validate,
  change,
}: {
  saved?: ReactNode;
  files: File[];
  disabled: boolean;
  accept: string;
  error: string;
  issues: QuantitySheetValidationIssue[];
  validate: (batch: File[]) => boolean;
  change: (files: File[]) => void;
}) {
  const [preview, setPreview] = useState("");
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (preview) return () => URL.revokeObjectURL(preview);
  }, [preview]);
  useEffect(() => {
    if (!preview || !panel) return;
    return activateMobilePanel(panel, () => setPreview(""));
  }, [preview, panel]);
  const validation = quantityValidationProps(issues, target);
  return (
    <Card
      className="quantity-mobile-paper"
      title="纸质数量统计表"
      extra={
        <Tag color="danger" fill="outline">
          必传
        </Tag>
      }
    >
      {saved}
      <div
        role="group"
        aria-label="纸质数量统计表（必传）"
        id={validation.id}
        aria-describedby={validation["aria-describedby"]}
      >
        <ImageUploader
          ref={(handle) =>
            syncNativeField(handle?.nativeElement, {
              "aria-label": "选择照片或 PDF",
              "aria-describedby": validation["aria-describedby"],
              "aria-invalid": validation["aria-invalid"],
            })
          }
          accept={accept}
          multiple
          disableUpload={disabled}
          preview={false}
          deletable={false}
          value={files.map(localItem)}
          beforeUpload={(file, batch) => {
            // Stage the complete original batch once. Returning null prevents
            // eager thumbnail creation for PDFs and premature per-file uploads.
            if (!disabled && file === batch[0]) {
              const next = [...files, ...batch];
              if (validate(next)) change(next);
            }
            return null;
          }}
          upload={(file) => Promise.resolve(localItem(file))}
          renderItem={() => null}
        >
          <span className="quantity-mobile-file-button">
            <UploadOutlined aria-hidden />
            选择照片或 PDF
          </span>
        </ImageUploader>
        <div className="quantity-mobile-file-note">
          支持 PDF、JPEG、PNG、HEIC、HEIF、WebP。最多 20 个，共 30 MiB，保存时按顺序合并为 PDF。
        </div>
        {error ? (
          <div role="alert" className="quantity-field-error">
            {error}
          </div>
        ) : null}
        <QuantityFieldError issues={issues} target={target} />
      </div>
      {files.length ? (
        <ol aria-label="待保存的纸质附件" className="quantity-mobile-file-list">
          {files.map((file, index) => (
            <li key={index + "-" + file.name}>
              <span>{file.name}</span>
              {/\.(jpe?g|png|webp)$/i.test(file.name) ? (
                <Button
                  color="primary"
                  fill="none"
                  aria-label={"预览 " + file.name}
                  onClick={() => setPreview(URL.createObjectURL(file))}
                >
                  预览
                </Button>
              ) : null}
              <Button
                color="danger"
                fill="none"
                disabled={disabled}
                aria-label={"移除 " + file.name}
                onClick={() => change(files.filter((_, position) => position !== index))}
              >
                移除
              </Button>
            </li>
          ))}
        </ol>
      ) : null}
      {preview
        ? createPortal(
            <div
              ref={setPanel}
              tabIndex={-1}
              className="react-quantity-layout quantity-mobile-preview"
              role="dialog"
              aria-modal="true"
              aria-label="纸质附件预览"
            >
              <ImageViewer visible image={preview} onClose={() => setPreview("")} />
              {/* The library's mask is aria-hidden. Keep the close action outside it. */}
              <div className="quantity-mobile-preview-actions">
                <Button color="primary" block onClick={() => setPreview("")}>
                  关闭预览
                </Button>
                <SafeArea position="bottom" />
              </div>
            </div>,
            document.body,
          )
        : null}
    </Card>
  );
}
