import { UploadOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Typography, Upload, type UploadFile } from "antd";
import { useState } from "react";

import type { BillingWorkflowAttachment } from "../../../api/workflows";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useLatestRequest } from "../../../hooks/useLatestRequest";

export const workflowScanUploadHelp = "支持 PDF、JPEG、PNG，单个附件不超过 30 MiB。图片上传后会转换为 PDF。";

/** Keep a failed scan in memory so retry never requires choosing it again. */
export function WorkflowScanUpload({
  attachment,
  label,
  disabled,
  id,
  pending,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  onUpload,
}: {
  attachment: BillingWorkflowAttachment | null;
  label: string;
  disabled: boolean;
  id?: string;
  pending: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onUpload: (file: File) => Promise<BillingWorkflowAttachment | undefined>;
}) {
  const mobile = useIsMobileLayout();
  const busy = disabled || pending;
  const [selected, setSelected] = useState<File | null>(null);
  const [status, setStatus] = useState<UploadFile["status"]>();
  const [validationError, setValidationError] = useState("");
  const request = useLatestRequest();
  async function upload(file: File) {
    if (busy) return;
    if (!/\.(pdf|jpe?g|png)$/i.test(file.name) || !file.size || file.size > 30 * 1024 * 1024) {
      setValidationError("请选择非空的 PDF、JPEG 或 PNG 文件，单个附件不超过 30 MiB。");
      return;
    }
    const isCurrent = request.begin();
    setValidationError("");
    setSelected(file);
    setStatus("uploading");
    try {
      const uploaded = await onUpload(file);
      if (isCurrent()) setStatus(uploaded ? "done" : "error");
    } catch {
      if (isCurrent()) setStatus("error");
    }
  }
  const complete = status === "done" || !selected;
  const fileList: UploadFile[] =
    selected || attachment
      ? [
          {
            uid: attachment?.id || "selected-scan",
            name: complete && attachment ? attachment.originalName : selected!.name,
            size: complete && attachment ? attachment.sizeBytes : selected?.size,
            status: status || "done",
            url:
              complete && attachment
                ? `/api/billing-workflows/attachments/${encodeURIComponent(attachment.id)}`
                : undefined,
          },
        ]
      : [];
  return (
    <Flex
      vertical
      gap={4}
      onDragOverCapture={(event) => {
        event.preventDefault();
        if (busy || event.dataTransfer?.items?.length > 1) event.stopPropagation();
      }}
      onDropCapture={(event) => {
        // Reject the batch before the single-file picker silently takes its first file.
        event.preventDefault();
        if (busy || event.dataTransfer.files.length > 1) {
          event.stopPropagation();
          if (!busy) setValidationError("每次只能上传一个扫描件，请选择一个文件。");
        }
      }}
    >
      <Upload
        type={mobile ? "select" : "drag"}
        hasControlInside
        accept={{ format: ".pdf,.jpg,.jpeg,.png", filter: "native" }}
        disabled={busy}
        fileList={fileList}
        maxCount={1}
        showUploadList={{ showRemoveIcon: false, showPreviewIcon: true, showDownloadIcon: complete }}
        beforeUpload={() => false}
        onChange={({ file, fileList: next }) => {
          const original = next.find((item) => item.uid === file.uid)?.originFileObj;
          if (original && file.status !== "removed") void upload(original);
        }}
      >
        <Button
          id={id}
          aria-label={`上传${label}`}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          icon={<UploadOutlined aria-hidden />}
          disabled={busy}
          loading={pending}
          type={mobile ? "default" : "link"}
          onKeyDown={
            mobile
              ? undefined
              : (event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }
          }
          size="small"
        >
          上传扫描件
        </Button>
        {!mobile && <Typography.Text type="secondary">或拖拽单个文件到这里</Typography.Text>}
      </Upload>
      {pending ? <Typography.Text role="status">正在上传扫描件…</Typography.Text> : null}
      {status === "error" && selected ? (
        <Button disabled={busy} size="small" onClick={() => void upload(selected)}>
          重试上传
        </Button>
      ) : null}
      {validationError ? <Alert role="alert" showIcon type="error" title={validationError} /> : null}
    </Flex>
  );
}
