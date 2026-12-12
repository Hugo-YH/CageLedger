import { ResponsiveImage as Image } from "../../components/ui/ResponsiveImage";
import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Space, Tooltip, Upload } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { List } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { MobileInspectionUpload } from "./MobileInspectionUpload";
import { DeleteOutlined, PlusOutlined, SwapOutlined } from "@ant-design/icons";

import { referenceImageDisplayUrl } from "../../../domain/inspectionCatalog";
import type { InspectionReferenceImageRow } from "../../../domain/inspectionCatalog";
import { useUploadInspectionCatalogImage } from "../../api/animalManagement";

const IMAGE_ACCEPT = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";

export function InspectionReferenceImages({
  value = [],
  onChange,
  disabled,
  onUploading,
}: {
  value?: InspectionReferenceImageRow[];
  onChange?: (rows: InspectionReferenceImageRow[]) => void;
  disabled?: boolean;
  onUploading?: (pending: boolean) => void;
}) {
  const mobile = useIsMobileLayout();
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  const active = useRef(false);
  const feedback = useOperationFeedback();
  const upload = useUploadInspectionCatalogImage();
  const [uploadError, setUploadError] = useState("");

  function uploadImage(file: File, index?: number) {
    if (disabled || active.current) return;
    active.current = true;
    onUploading?.(true);
    setUploadError("");
    upload.mutate(file, {
      onSuccess: (result) => {
        // Retain edits made while the request was in flight, replacing only
        // the selected row's URL. Removing rows is disabled until settlement.
        const current = latest.current;
        onChange?.(
          index === undefined
            ? [...current, { url: result.url, desc: "" }]
            : current.map((row, position) => (position === index ? { ...row, url: result.url } : row)),
        );
        feedback.success("巡检参考图已上传", "已加入当前草稿，保存草稿并发布后生效。");
      },
      onSettled: () => {
        active.current = false;
        onUploading?.(false);
      },
      onError: (error) => {
        setUploadError(error instanceof Error ? error.message : "图片上传失败，请重新选择图片重试");
      },
    });
  }

  const uploadProps = {
    accept: IMAGE_ACCEPT,
    maxCount: 1,
    showUploadList: false,
    disabled: disabled || upload.isPending,
  };
  return (
    <div className="inspection-reference-images">
      {upload.isPending && <div role="status">正在上传参考图…</div>}
      {uploadError ? <Alert showIcon type="error" title={uploadError} /> : null}
      {value.length === 0 && <div className="inspection-reference-images-empty">暂无参考图</div>}
      {value.map((row, index) => {
        const displayUrl = referenceImageDisplayUrl(row.url);
        const thumbnail = (
          <Image
            className="inspection-reference-image-thumb"
            width={56}
            height={56}
            src={displayUrl}
            alt={row.desc || "参考图"}
            preview={{ src: displayUrl }}
            fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='56'%3E%3Crect width='100%25' height='100%25' fill='%23f0f2f5'/%3E%3C/svg%3E"
          />
        );
        const description = (
          <Input
            className="inspection-reference-image-desc"
            aria-label={`参考图 ${index + 1} 的图片说明`}
            placeholder="图片说明（可选）"
            value={row.desc || ""}
            disabled={disabled}
            onChange={(event) =>
              onChange?.(
                value.map((item, position) => (position === index ? { ...item, desc: event.target.value } : item)),
              )
            }
          />
        );
        const remove = () => onChange?.(value.filter((_, rowIndex) => rowIndex !== index));
        if (mobile)
          return (
            <List key={`${row.url}-${index}`}>
              <List.Item prefix={thumbnail}>{description}</List.Item>
              <List.Item>
                <Space wrap>
                  <MobileInspectionUpload
                    accept={IMAGE_ACCEPT}
                    disabled={disabled || upload.isPending}
                    label={`替换图片 ${index + 1}`}
                    onFiles={([file]) => uploadImage(file, index)}
                  />
                  <Button
                    danger
                    disabled={disabled || upload.isPending}
                    aria-label={`移除参考图 ${index + 1}`}
                    onClick={remove}
                  >
                    移除
                  </Button>
                </Space>
              </List.Item>
            </List>
          );
        return (
          <div className="inspection-reference-image-row" key={`${row.url}-${index}`}>
            {thumbnail}
            {description}
            <Space.Compact>
              <Upload
                {...uploadProps}
                beforeUpload={(file) => {
                  uploadImage(file, index);
                  return Upload.LIST_IGNORE;
                }}
              >
                <Tooltip title="替换图片">
                  <Button icon={<SwapOutlined aria-hidden="true" />} disabled={disabled || upload.isPending} />
                </Tooltip>
              </Upload>
              <Tooltip title="移除该参考图">
                <Button
                  danger
                  icon={<DeleteOutlined aria-hidden="true" />}
                  disabled={disabled || upload.isPending}
                  onClick={remove}
                />
              </Tooltip>
            </Space.Compact>
          </div>
        );
      })}
      {mobile ? (
        <MobileInspectionUpload
          label="添加参考图"
          accept={IMAGE_ACCEPT}
          disabled={disabled || upload.isPending}
          onFiles={([file]) => uploadImage(file)}
        />
      ) : (
        <Upload
          {...uploadProps}
          beforeUpload={(file) => {
            uploadImage(file);
            return Upload.LIST_IGNORE;
          }}
        >
          <Button
            className="inspection-reference-image-add"
            icon={<PlusOutlined aria-hidden="true" />}
            disabled={disabled || upload.isPending}
          >
            添加参考图
          </Button>
        </Upload>
      )}
    </div>
  );
}
