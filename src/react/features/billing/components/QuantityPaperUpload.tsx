import { QuantityMobilePaper } from "./QuantityMobilePaper";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { UploadOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Tag, Typography, Upload } from "antd";
import { useState } from "react";

import type { QuantitySheetValidationIssue } from "../../../../domain/quantitySheets";
import type { QuantitySheetPaperAttachment } from "../../../api/contracts";
import { downloadQuantitySheetPaperAttachment } from "../../../api/quantitySheets";
import { ActionIcon } from "../../../components/ui/ActionIcon";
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
    <Flex vertical={mobile} wrap={!mobile} align={mobile ? undefined : "center"} gap={mobile ? 4 : 8}>
      <Typography.Text className="quantity-paper-name" style={{ overflowWrap: "anywhere" }}>
        {saved.fileName}
      </Typography.Text>
      {mobile && <Typography.Text type="secondary">已合并为一份 PDF。</Typography.Text>}
      {mobile && files.length ? <Typography.Text type="secondary">保存后将替换现有附件。</Typography.Text> : null}
      <Flex>
        <PaperAttachmentDownloadButton
          icon={mobile ? undefined : <ActionIcon name="download" />}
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
    <div className="quantity-field-cluster quantity-paper-section">
      <div className="field-cluster-head">
        <h3 data-quantity-section="paper" tabIndex={-1}>
          纸质数量统计表
        </h3>
        {!saved && !files.length && <Typography.Text type="danger">必传</Typography.Text>}
        <HelpPopover label="纸质数量统计表上传说明">
          支持 PDF、JPEG、PNG、HEIC、HEIF 和 WebP，最多 20 个文件，合计不超过 30 MiB。保存时按列表顺序合并为一份 PDF。
        </HelpPopover>
        <span aria-live="polite">
          {files.length ? (
            <Tag color={saved ? "warning" : "blue"}>
              {files.length} 个文件待保存{saved ? "，保存后将替换现有附件" : ""}
            </Tag>
          ) : saved ? (
            <Tag color="success">保留现有附件</Tag>
          ) : null}
        </span>
      </div>
      <div className="field-cluster-body">
        <Flex vertical gap={8}>
          {attachment}
          <Flex
            vertical
            gap={4}
            id={validation.id}
            role="group"
            aria-label={saved ? "纸质数量统计表（可替换）" : "纸质数量统计表（必传）"}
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
            <ol className="quantity-paper-list" aria-label="待保存的纸质附件">
              {files.map((file, index) => (
                <li key={`${index}-${file.name}`}>
                  <Flex wrap gap={8} align="center">
                    <Typography.Text className="quantity-paper-name">{file.name}</Typography.Text>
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
