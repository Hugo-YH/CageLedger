import { QuantityMobilePaper } from "./QuantityMobilePaper";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { UploadOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Typography, Upload } from "antd";
import { useState } from "react";

import type { QuantitySheetValidationIssue } from "../../../../domain/quantitySheets";
import type { QuantitySheetPaperAttachment } from "../../../api/contracts";
import { downloadQuantitySheetPaperAttachment } from "../../../api/quantitySheets";
import { HelpPopover } from "../../../components/ui";
import { quantityValidationProps } from "../quantityValidation";
import { PaperAttachmentDownloadButton } from "./PaperAttachmentDownloadButton";
import { QuantityFieldError } from "./QuantityFieldError";

const paperFileExtensions = [".pdf", ".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp"];
const acceptedPaperFiles = [
  ...paperFileExtensions,
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/heif",
  "image/webp",
].join(",");
const paperTarget = { field: "paperAttachment" } as const;

export function QuantityPaperUpload({
  files,
  onFiles,
  saved,
  savedUpdatedAt,
  validationIssues,
  disabled,
}: {
  files: File[];
  onFiles: (files: File[]) => void;
  saved?: QuantitySheetPaperAttachment;
  savedUpdatedAt?: string;
  validationIssues: QuantitySheetValidationIssue[];
  disabled: boolean;
}) {
  const [error, setError] = useState("");
  const validation = quantityValidationProps(validationIssues, paperTarget);

  const mobile = useIsMobileLayout();
  function validate(next: File[]) {
    if (next.some((file) => !file.size || !paperFileExtensions.some((ext) => file.name.toLowerCase().endsWith(ext)))) {
      setError("请选择非空的 PDF、JPEG、PNG、HEIC、HEIF 或 WebP 文件。");
      return false;
    }
    if (next.length > 20 || next.reduce((bytes, file) => bytes + file.size, 0) > 30 * 1024 * 1024) {
      setError("最多上传 20 个文件，合计不得超过 30 MiB。");
      return false;
    }
    setError("");
    return true;
  }

  const attachment = saved ? (
    <Flex vertical gap={4}>
      <Typography.Text style={{ overflowWrap: "anywhere" }}>{saved.fileName}</Typography.Text>
      <Typography.Text type="secondary">已合并为一份 PDF。</Typography.Text>
      {files.length ? <Typography.Text type="secondary">保存后将替换现有附件。</Typography.Text> : null}
      <Flex>
        <PaperAttachmentDownloadButton
          download={() => downloadQuantitySheetPaperAttachment(saved.sheetId, savedUpdatedAt)}
        />
      </Flex>
    </Flex>
  ) : null;
  if (mobile)
    return (
      <QuantityMobilePaper
        saved={attachment}
        files={files}
        disabled={disabled}
        accept={acceptedPaperFiles}
        error={error}
        issues={validationIssues}
        validate={validate}
        change={(next) => {
          setError("");
          onFiles(next);
        }}
      />
    );
  return (
    <div className="field-cluster quantity-field-cluster">
      <div className="field-cluster-head">
        <h3>纸质数量统计表</h3>
        <Typography.Text type="danger">必传</Typography.Text>
        <HelpPopover label="纸质数量统计表上传说明">
          支持 PDF、JPEG、PNG、HEIC、HEIF 和 WebP，最多 20 个文件，合计不超过 30 MiB。保存时按列表顺序合并为一份 PDF。
        </HelpPopover>
      </div>
      <div className="field-cluster-body">
        <Flex vertical gap={8}>
          {attachment}
          <Flex
            vertical
            gap={4}
            id={validation.id}
            role="group"
            aria-label="纸质数量统计表（必传）"
            aria-describedby={validation["aria-describedby"]}
          >
            <Upload.Dragger
              aria-invalid={validation["aria-invalid"]}
              accept={{ format: acceptedPaperFiles, filter: "native" }}
              beforeUpload={(file, selected) => {
                if (!disabled && file === selected[0]) {
                  const next = [...files, ...selected];
                  if (validate(next)) onFiles(next);
                }
                return Upload.LIST_IGNORE;
              }}
              disabled={disabled}
              multiple
              showUploadList={false}
            >
              <Flex wrap gap={8} align="center" justify="center">
                <UploadOutlined aria-hidden />
                <span>点击或拖拽上传纸质数量统计表</span>
              </Flex>
            </Upload.Dragger>
            {error ? <Alert role="alert" type="error" showIcon title={error} /> : null}
            <QuantityFieldError issues={validationIssues} target={paperTarget} />
          </Flex>
          {files.length ? (
            <ol aria-label="待保存的纸质附件">
              {files.map((file, index) => (
                <li key={`${index}-${file.name}`}>
                  <Flex wrap gap={8} align="center">
                    <Typography.Text style={{ overflowWrap: "anywhere" }}>{file.name}</Typography.Text>
                    <Button
                      aria-label={`移除 ${file.name}`}
                      disabled={disabled}
                      size="small"
                      type="text"
                      onClick={() => {
                        setError("");
                        onFiles(files.filter((_, position) => position !== index));
                      }}
                    >
                      移除
                    </Button>
                  </Flex>
                </li>
              ))}
            </ol>
          ) : null}
        </Flex>
      </div>
    </div>
  );
}
