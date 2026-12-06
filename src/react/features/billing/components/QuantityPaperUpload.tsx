import { ExclamationCircleOutlined, UploadOutlined } from "@ant-design/icons";
import { Alert, Button, Flex, Typography, Upload } from "antd";
import { useState } from "react";

import type { QuantitySheetPaperAttachment } from "../../../api/contracts";
import { downloadQuantitySheetPaperAttachment } from "../../../api/quantitySheets";
import { HelpPopover } from "../../../components/ui";
import { PaperAttachmentDownloadButton } from "./PaperAttachmentDownloadButton";

export function QuantityPaperUpload({
  files,
  onFiles,
  saved,
  disabled,
}: {
  files: File[];
  onFiles: (files: File[]) => void;
  saved?: QuantitySheetPaperAttachment;
  disabled: boolean;
}) {
  const [error, setError] = useState("");

  function addFiles(selected: File[]) {
    const next = [...files, ...selected];
    if (selected.some((file) => !/\.(pdf|jpe?g|png)$/i.test(file.name) || !file.size)) {
      setError("请选择非空的 PDF、JPEG 或 PNG 文件。");
      return;
    }
    if (next.length > 20 || next.reduce((bytes, file) => bytes + file.size, 0) > 30 * 1024 * 1024) {
      setError("最多上传 20 个文件，合计不得超过 30 MiB。");
      return;
    }
    setError("");
    onFiles(next);
  }

  return (
    <div className="field-cluster quantity-field-cluster">
      <div className="field-cluster-head">
        <h3>纸质数量统计表</h3>
        <HelpPopover label="纸质数量统计表上传说明" icon={<ExclamationCircleOutlined aria-hidden="true" />}>
          选填。支持 PDF、JPEG、PNG，最多 20 个文件，合计不超过 30 MiB。保存时按列表顺序合并为一份 PDF。
        </HelpPopover>
      </div>
      <div className="field-cluster-body">
        <Flex vertical gap={8}>
          {saved ? (
            <Flex wrap gap={8} align="center">
              <Typography.Text type="secondary">
                {files.length ? "保存后将替换现有附件。" : "已有纸质附件。"}
              </Typography.Text>
              <PaperAttachmentDownloadButton download={() => downloadQuantitySheetPaperAttachment(saved.sheetId)} />
            </Flex>
          ) : null}
          <Upload.Dragger
            accept={{ format: ".pdf,.jpg,.jpeg,.png", filter: "native" }}
            beforeUpload={(file, selected) => {
              if (!disabled && file === selected[0]) addFiles(selected);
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
