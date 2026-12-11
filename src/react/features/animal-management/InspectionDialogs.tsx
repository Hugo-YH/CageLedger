import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useEffect, useState } from "react";
import { Button, Form, Image, Space, Upload } from "antd";
import { Modal } from "../../components/ui/Modal";
import { FormFieldLabel } from "../../components/ui/FormFieldLabel";
import type { UploadFile } from "antd";
import { UploadOutlined } from "@ant-design/icons";

import type { InspectionAnswer, InspectionCatalogNode } from "../../api/contracts";

export type ReferencePreview = {
  images: Array<{ url: string; desc?: string }>;
  initialIndex: number;
  title: string;
};

type SelectedPhoto = NonNullable<UploadFile["originFileObj"]>;

export function FindingCaptureDialog({
  node,
  answer,
  onClose,
  onConfirm,
  onReference,
}: {
  node: InspectionCatalogNode;
  answer?: InspectionAnswer;
  onClose: () => void;
  onConfirm: (result: { answer: Partial<InspectionAnswer>; files: File[] }) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const [rackHint, setRackHint] = useState(answer?.rackHint || answer?.locationHint || "");
  const [cageNumber, setCageNumber] = useState(answer?.cageNumber || "");
  const [animalIdentifier, setAnimalIdentifier] = useState(answer?.animalIdentifier || "");
  const [note, setNote] = useState(answer?.note || "");
  const [subOption, setSubOption] = useState(answer?.subOption || "");
  const [files, setFiles] = useState<SelectedPhoto[]>([]);
  const [photoError, setPhotoError] = useState("");
  const [preview, setPreview] = useState("");
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  const images = node.config?.referenceImages || [];
  const confirmFinding = () =>
    onConfirm({
      answer: {
        locationHint: formatLocationHint(rackHint, cageNumber),
        rackHint,
        cageNumber,
        animalIdentifier,
        note,
        subOption,
      },
      files,
    });

  return (
    <Modal
      centered
      className="inspection-finding-modal"
      destroyOnHidden
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" onClick={confirmFinding}>
            确认异常
          </Button>
        </Space>
      }
      onCancel={onClose}
      open
      title={
        <div className="inspection-finding-modal-title">
          <div>
            <span>异常登记</span>
            <strong>{node.name}</strong>
            <small>{node.description || "补充异常定位和现场说明。"}</small>
          </div>
          {images.length ? (
            <Button size="small" onClick={() => onReference({ images, initialIndex: 0, title: node.name })}>
              图例 {images.length}
            </Button>
          ) : null}
        </div>
      }
      width={720}
    >
      <div className="inspection-finding-modal-body">
        {images.length ? (
          <section className="inspection-reference-strip" aria-label="参考图例">
            <div>
              <strong>参考图例</strong>
              <span>{node.config?.referenceOrigin === "same_name" ? "同类指标共享" : "当前指标"}</span>
            </div>
            <div className="inspection-reference-images">
              {images.map((image, index) => (
                <Button
                  aria-label={`放大查看${image.desc || node.name}`}
                  className="inspection-reference-button"
                  key={image.url}
                  onClick={() => onReference({ images, initialIndex: index, title: node.name })}
                >
                  <img alt={image.desc || node.name} src={image.url} />
                </Button>
              ))}
            </div>
          </section>
        ) : null}
        <Form layout="vertical">
          <div className="inspection-location-grid">
            <Form.Item label="笼架">
              <Input value={rackHint} onChange={(event) => setRackHint(event.target.value)} />
            </Form.Item>
            <Form.Item label="笼号">
              <Input value={cageNumber} onChange={(event) => setCageNumber(event.target.value)} />
            </Form.Item>
          </div>
          <Form.Item label="动物标识">
            <Input value={animalIdentifier} onChange={(event) => setAnimalIdentifier(event.target.value)} />
          </Form.Item>
          <Form.Item label="现场说明">
            <Input.TextArea value={note} onChange={(event) => setNote(event.target.value)} />
          </Form.Item>
          {node.config?.subOptions?.length ? (
            <Form.Item label="异常类型">
              <Select
                allowClear
                options={node.config.subOptions.map((option) => ({
                  label: option.label || option.nameCn || option.name || option.value || option.id,
                  value: option.value || option.id || "",
                }))}
                placeholder="请选择异常类型"
                value={subOption || undefined}
                onChange={(value) => setSubOption(value || "")}
              />
            </Form.Item>
          ) : null}
          <Form.Item
            label={<FormFieldLabel label="现场照片" help="支持 JPEG、PNG、WebP，最多 3 张，单张不超过 10 MiB。" />}
            validateStatus={photoError ? "error" : undefined}
            help={photoError}
          >
            <Upload
              accept="image/jpeg,image/png,image/webp"
              beforeUpload={(file, selected) => {
                if (files.length + selected.indexOf(file) >= 3) {
                  setPhotoError("最多选择 3 张现场照片；请先移除不需要的照片。");
                  return Upload.LIST_IGNORE;
                }
                if (
                  !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
                  file.size > 10 * 1024 * 1024 ||
                  !file.size
                ) {
                  setPhotoError("请选择非空的 JPEG、PNG 或 WebP 图片，单张不超过 10 MiB。");
                  return Upload.LIST_IGNORE;
                }
                setPhotoError("");
                return false;
              }}
              fileList={files.map((file) => ({
                uid: file.uid || `${file.name}-${file.lastModified}`,
                originFileObj: file,
                name: file.name,
                status: "done",
              }))}
              listType="picture"
              onPreview={(file) => {
                if (file.originFileObj) setPreview(URL.createObjectURL(file.originFileObj));
              }}
              maxCount={3}
              multiple
              onChange={({ fileList }) =>
                setFiles(
                  fileList
                    .reduce<SelectedPhoto[]>((next, item) => {
                      if (item.originFileObj) next.push(item.originFileObj);
                      return next;
                    }, [])
                    .slice(0, 3),
                )
              }
            >
              <Button icon={<UploadOutlined aria-hidden />} disabled={files.length >= 3}>
                选择现场照片
              </Button>
            </Upload>
            {preview ? (
              <Image
                alt="现场照片预览"
                src={preview}
                style={{ display: "none" }}
                preview={{
                  open: true,
                  onOpenChange: (open) => {
                    if (!open) setPreview("");
                  },
                }}
              />
            ) : null}
          </Form.Item>
        </Form>
        {node.config?.suggestionMeasure ? (
          <p className="inspection-suggestion">
            <strong>参考处置：</strong>
            {node.config.suggestionMeasure}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

export function ReferenceImageDialog({ preview, onClose }: { preview: ReferencePreview; onClose: () => void }) {
  return (
    <Modal
      centered
      className="inspection-image-modal"
      classNames={{ container: "inspection-image-modal-container" }}
      destroyOnHidden
      footer={null}
      onCancel={onClose}
      open
      title={
        <span>
          {preview.title}
          {preview.images.length > 1 ? <small>{preview.images.length} 张参考图例</small> : null}
        </span>
      }
      width="min(920px, calc(100vw - 32px))"
    >
      <Image.PreviewGroup>
        <div className="inspection-image-gallery" aria-label="参考图例列表">
          {preview.images.map((image, index) => (
            <figure key={image.url}>
              <Image
                alt={image.desc || `${preview.title}图例 ${index + 1}`}
                preview={{ cover: "放大查看" }}
                src={image.url}
              />
              <figcaption>{image.desc || `图例 ${index + 1}`}</figcaption>
            </figure>
          ))}
        </div>
      </Image.PreviewGroup>
    </Modal>
  );
}

function formatLocationHint(rackHint: string, cageNumber: string) {
  return [rackHint && `笼架 ${rackHint}`, cageNumber && `笼号 ${cageNumber}`].filter(Boolean).join(" · ");
}
