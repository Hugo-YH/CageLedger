import { PaperClipOutlined, UploadOutlined } from "@ant-design/icons";
import { ResponsiveConfirm } from "../../../components/ui/ResponsiveConfirm";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Typography, Upload, type UploadFile } from "antd";
import { useState } from "react";

import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { isWorkflowPhone, type WorkflowScanUploadProps } from "./workflowScan";
import { WorkflowMobileScan } from "./WorkflowMobileScan";
import type { useWorkflowScans } from "./useWorkflowScans";

export function WorkflowScanReadWarning({ query }: { query: ReturnType<typeof useWorkflowScans>["query"] }) {
  if (!query.isError) return null;
  return (
    <Alert
      showIcon
      style={{ marginBottom: 12 }}
      title="无法读取已上传扫描件"
      type="warning"
      action={
        <Button loading={query.isFetching} onClick={() => void query.refetch()}>
          重试读取扫描件
        </Button>
      }
    />
  );
}

export function WorkflowScanUpload(props: WorkflowScanUploadProps) {
  const { label, attachments, readOnly, requireReplacement, disabled, onDelete } = props;
  return (
    <Flex vertical gap={6} role="group" aria-label={label}>
      {readOnly ? (
        <Typography.Text type="secondary">已锁定，扫描件仅供查看。</Typography.Text>
      ) : isWorkflowPhone() ? (
        <WorkflowMobileScan {...props} />
      ) : (
        <WorkflowDesktopScan {...props} />
      )}
      {attachments.map((file, index) => (
        <Flex key={file.id} gap={8} align="center">
          <PaperClipOutlined aria-hidden />
          <Flex vertical flex="1" style={{ minWidth: 0 }}>
            <Typography.Link
              href={`/api/billing-workflows/attachments/${encodeURIComponent(file.id)}`}
              target="_blank"
              rel="noreferrer"
              style={{ overflowWrap: "anywhere" }}
            >
              {file.originalName}
            </Typography.Link>
            {attachments.length > 1 && (
              <Typography.Text type="secondary">
                第 {index + 1} 份 · {file.createdAt?.replace("T", " ").slice(0, 19)} ·{" "}
                {Math.ceil(file.sizeBytes / 1024)} KB
              </Typography.Text>
            )}
          </Flex>
          {!readOnly && !requireReplacement && (
            <ResponsiveConfirm
              title="删除这份扫描件？"
              description={
                <div style={{ maxWidth: "min(280px,60vw)", overflowWrap: "anywhere" }}>
                  {file.originalName}
                  {attachments.length > 1 ? `（第 ${index + 1} 份）` : ""}。删除立即生效，取消表单也不会恢复。
                </div>
              }
              okText="确认删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              disabled={disabled}
              onConfirm={() => onDelete(file)}
            >
              <Button
                danger
                size="small"
                type="link"
                disabled={disabled}
                aria-label={`删除${file.originalName}${attachments.length > 1 ? "（第 " + (index + 1) + " 份）" : ""}`}
              >
                删除
              </Button>
            </ResponsiveConfirm>
          )}
        </Flex>
      ))}
      {!readOnly && requireReplacement && (
        <Typography.Text type="secondary">技术服务费结算单需保留一份，请先上传新扫描件再删除旧件。</Typography.Text>
      )}
    </Flex>
  );
}

/** Keep a failed scan in memory so retry never requires choosing it again. */
function WorkflowDesktopScan({
  label,
  disabled,
  id,
  pending,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  onUpload,
}: WorkflowScanUploadProps) {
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
  const fileList: UploadFile[] =
    selected && status !== "done" ? [{ uid: "selected-scan", name: selected.name, size: selected.size, status }] : [];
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
        type="drag"
        hasControlInside
        accept={{ format: ".pdf,.jpg,.jpeg,.png", filter: "native" }}
        disabled={busy}
        fileList={fileList}
        maxCount={1}
        showUploadList={{ showRemoveIcon: false, showPreviewIcon: true, showDownloadIcon: false }}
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
          type="link"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation();
          }}
          size="small"
        >
          上传扫描件
        </Button>
        <Typography.Text type="secondary">或拖拽单个文件到这里</Typography.Text>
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
