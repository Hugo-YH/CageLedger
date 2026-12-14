import { CameraOutlined, FolderOpenOutlined } from "@ant-design/icons";
import { Alert, Flex, Typography, Upload } from "antd";
import { Image } from "antd-mobile";
import { useEffect, useRef, useState } from "react";

import { Modal } from "../../../components/ui/Modal";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import {
  acceptedScanFiles,
  isPdf,
  maxPages,
  normalizePhotoName,
  scanBytes,
  validateScanBatch,
  type WorkflowScanUploadProps,
} from "./workflowScan";

export function WorkflowMobileScan({
  label,
  attachment,
  id,
  disabled,
  pending,
  uploadError,
  onUpload,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
}: WorkflowScanUploadProps) {
  const [pages, setPages] = useState<File[]>([]);
  const [index, setIndex] = useState(0);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(false);
  const request = useLatestRequest();
  const sending = useRef(false);
  const busy = disabled || pending;
  const page = pages[index];
  const pdf = page && isPdf(page);

  useEffect(() => {
    if (preview) return () => URL.revokeObjectURL(preview);
  }, [preview]);

  function show(files: File[], position: number) {
    const selected = files[position];
    setPages(files);
    setIndex(position);
    setPreview(selected && !isPdf(selected) ? URL.createObjectURL(selected) : "");
    setError("");
    if (files !== pages) setFailed(false);
  }

  function add(files: File[], camera: boolean) {
    if (busy || sending.current || !files.length) return;
    const next = [...pages, ...files.map(normalizePhotoName)];
    const message = validateScanBatch(next, camera);
    if (message) return setError(message);
    show(next, pages.length);
  }

  function move(offset: number) {
    const next = [...pages];
    const position = index + offset;
    [next[index], next[position]] = [next[position], next[index]];
    show(next, position);
  }

  function discard() {
    if (!busy && !sending.current) show([], 0);
  }

  async function submit() {
    if (!page || busy || sending.current) return;
    const current = request.begin();
    sending.current = true;
    setError("");
    setFailed(false);
    try {
      const saved = await onUpload(pages.length === 1 ? page : pages);
      if (!current()) return;
      if (saved) show([], 0);
      else setFailed(true);
    } catch {
      if (current()) setFailed(true);
    } finally {
      sending.current = false;
    }
  }

  function picker(camera: boolean, more = false) {
    const blocked = busy || (more && pages.length >= maxPages);
    const text = camera ? (more ? "继续拍照" : "拍照上传") : "选择文件";
    return (
      <Upload
        accept={camera ? "image/*" : acceptedScanFiles}
        capture={camera ? "environment" : undefined}
        multiple={!camera}
        disabled={blocked}
        showUploadList={false}
        beforeUpload={(file, batch) => {
          if (file === batch[0]) add(batch, camera);
          return Upload.LIST_IGNORE;
        }}
      >
        <Button
          id={camera && !more ? id : undefined}
          aria-label={text}
          aria-describedby={more ? undefined : describedBy}
          aria-invalid={more ? undefined : invalid}
          icon={camera ? <CameraOutlined aria-hidden /> : <FolderOpenOutlined aria-hidden />}
          disabled={blocked}
          type={camera ? "primary" : "default"}
        >
          {text}
        </Button>
      </Upload>
    );
  }

  return (
    <Flex vertical gap={8} role="group" aria-label={label}>
      <Flex wrap gap={8}>
        {picker(true)}
        {picker(false)}
      </Flex>
      <Typography.Text type="secondary">可连续拍多页，确认后合并为 PDF。最多 20 张，合计 30 MiB。</Typography.Text>
      {attachment && (
        <Typography.Link
          href={`/api/billing-workflows/attachments/${encodeURIComponent(attachment.id)}`}
          target="_blank"
          rel="noreferrer"
          style={{ overflowWrap: "anywhere" }}
        >
          {attachment.originalName}
        </Typography.Link>
      )}
      {!page && error && <Alert role="alert" showIcon type="error" title={error} />}
      <Modal
        open={Boolean(page)}
        title={`确认上传 · ${label}`}
        width={640}
        destroyOnHidden
        mask={{ closable: false }}
        keyboard={!busy}
        closable={busy ? { disabled: true } : true}
        confirmLoading={pending}
        okButtonProps={{ disabled: busy }}
        cancelButtonProps={{ disabled: busy }}
        onCancel={discard}
        cancelText="取消"
        okText={failed ? "重试上传" : pages.length > 1 ? `合并上传（${pages.length} 页）` : "确认上传"}
        onOk={() => void submit()}
      >
        {page && (
          <Flex vertical gap={12}>
            <Typography.Text style={{ overflowWrap: "anywhere" }}>{page.name}</Typography.Text>
            {!pdf && (
              <>
                <Image
                  src={preview}
                  alt={`第 ${index + 1} 页预览`}
                  width="100%"
                  height="32vh"
                  fit="contain"
                  fallback={<span>当前浏览器无法预览这张照片，可以继续上传。</span>}
                />
                <Flex justify="space-between" align="center" wrap gap={4}>
                  <Button disabled={busy || index === 0} onClick={() => show(pages, index - 1)}>
                    上一页
                  </Button>
                  <span aria-live="polite">
                    第 {index + 1} / {pages.length} 页
                  </span>
                  <Button disabled={busy || index === pages.length - 1} onClick={() => show(pages, index + 1)}>
                    下一页
                  </Button>
                </Flex>
                <Flex wrap gap={8} align="center">
                  {picker(true, true)}
                  <Button type="link" disabled={busy || index === 0} onClick={() => move(-1)}>
                    前移
                  </Button>
                  <Button type="link" disabled={busy || index === pages.length - 1} onClick={() => move(1)}>
                    后移
                  </Button>
                  <Button
                    type="link"
                    danger
                    disabled={busy}
                    onClick={() => {
                      const next = pages.filter((_, position) => index !== position);
                      show(next, Math.max(0, Math.min(index, next.length - 1)));
                    }}
                  >
                    移除
                  </Button>
                </Flex>
              </>
            )}
            <Typography.Text type="secondary">
              {pdf ? "PDF 文件" : `共 ${pages.length} 张，按当前顺序生成一份 PDF`} ·{" "}
              {(scanBytes(pages) / 1024 / 1024).toFixed(1)} MiB
            </Typography.Text>
            {pending && <span role="status">正在上传扫描件…</span>}
            {(error || failed) && (
              <Alert
                role="alert"
                showIcon
                type="error"
                title={error || uploadError || "上传失败，照片已保留，请重试。"}
              />
            )}
          </Flex>
        )}
      </Modal>
    </Flex>
  );
}
