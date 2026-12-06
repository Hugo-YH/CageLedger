import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { Alert, Button, Image, Space, Tooltip, Upload } from "antd";
import { useState } from "react";
import type { UploadProps } from "antd";
import { DeleteOutlined, PlusOutlined, SwapOutlined } from "@ant-design/icons";

import { referenceImageDisplayUrl } from "../../../domain/inspectionCatalog";
import type { InspectionReferenceImageRow } from "../../../domain/inspectionCatalog";
import { useUploadInspectionCatalogImage } from "../../api/animalManagement";

const IMAGE_ACCEPT = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";

export function InspectionReferenceImages({
  value = [],
  onChange,
  disabled,
}: {
  value?: InspectionReferenceImageRow[];
  onChange?: (rows: InspectionReferenceImageRow[]) => void;
  disabled?: boolean;
}) {
  const feedback = useOperationFeedback();
  const upload = useUploadInspectionCatalogImage();
  const [uploadError, setUploadError] = useState("");

  function uploadImage(file: File, onDone: (url: string) => void) {
    setUploadError("");
    upload.mutate(file, {
      onSuccess: (result) => {
        onDone(result.url);
        feedback.success("巡检参考图已上传", "已加入当前草稿，保存草稿并发布后生效。");
      },
      onError: (error) => {
        setUploadError(error instanceof Error ? error.message : "图片上传失败，请重新选择图片重试");
      },
    });
  }

  function updateRow(index: number, patch: Partial<InspectionReferenceImageRow>) {
    onChange?.(value.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  }

  function uploadProps(onDone: (url: string) => void): UploadProps {
    return {
      accept: IMAGE_ACCEPT,
      maxCount: 1,
      showUploadList: false,
      disabled: disabled || upload.isPending,
      beforeUpload: (file) => {
        uploadImage(file, onDone);
        return Upload.LIST_IGNORE;
      },
    };
  }

  return (
    <div className="inspection-reference-images">
      {uploadError ? <Alert showIcon type="error" title={uploadError} /> : null}
      {value.length === 0 && <div className="inspection-reference-images-empty">暂无参考图</div>}
      {value.map((row, index) => {
        const displayUrl = referenceImageDisplayUrl(row.url);
        return (
          <div className="inspection-reference-image-row" key={`${row.url}-${index}`}>
            <Image
              className="inspection-reference-image-thumb"
              width={56}
              height={56}
              src={displayUrl}
              alt={row.desc || "参考图"}
              preview={{ src: displayUrl }}
              fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='56'%3E%3Crect width='100%25' height='100%25' fill='%23f0f2f5'/%3E%3C/svg%3E"
            />
            <Input
              className="inspection-reference-image-desc"
              placeholder="图片说明（可选）"
              value={row.desc || ""}
              disabled={disabled}
              onChange={(event) => updateRow(index, { desc: event.target.value })}
            />
            <Space.Compact>
              <Upload {...uploadProps((url) => updateRow(index, { url }))}>
                <Tooltip title="替换图片">
                  <Button icon={<SwapOutlined aria-hidden="true" />} disabled={disabled || upload.isPending} />
                </Tooltip>
              </Upload>
              <Tooltip title="移除该参考图">
                <Button
                  danger
                  icon={<DeleteOutlined aria-hidden="true" />}
                  disabled={disabled}
                  onClick={() => onChange?.(value.filter((_, rowIndex) => rowIndex !== index))}
                />
              </Tooltip>
            </Space.Compact>
          </div>
        );
      })}
      <Upload {...uploadProps((url) => onChange?.([...value, { url, desc: "" }]))}>
        <Button
          className="inspection-reference-image-add"
          icon={<PlusOutlined aria-hidden="true" />}
          disabled={disabled || upload.isPending}
        >
          添加参考图
        </Button>
      </Upload>
    </div>
  );
}
