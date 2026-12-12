import { ResponsiveImage as Image } from "../../components/ui/ResponsiveImage";
import { List } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { MobileInspectionUpload } from "./MobileInspectionUpload";
import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useEffect, useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Form, Space, Upload } from "antd";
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

const photoLimit = 3;
const photoTypes = ["image/jpeg", "image/png", "image/webp"];
function photoProblem(file: File, index: number) {
  if (index >= photoLimit) return "最多选择 3 张现场照片；请先移除不需要的照片。";
  if (!photoTypes.includes(file.type) || !file.size || file.size > 10 * 1024 * 1024)
    return "请选择非空的 JPEG、PNG 或 WebP 图片，单张不超过 10 MiB。";
  return "";
}

function selectableFile(file: File): SelectedPhoto {
  if (!("lastModifiedDate" in file))
    Object.defineProperty(file, "lastModifiedDate", { value: new Date(file.lastModified) });
  if (!("uid" in file)) Object.assign(file, { uid: crypto.randomUUID() });
  return file as SelectedPhoto;
}

export function FindingCaptureDialog({
  node,
  answer,
  initialFiles = [],
  onClose,
  onConfirm,
  onReference,
}: {
  node: InspectionCatalogNode;
  answer?: InspectionAnswer;
  initialFiles?: File[];
  onClose: () => void;
  onConfirm: (result: { answer: Partial<InspectionAnswer>; files: File[] }) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const [rackHint, setRackHint] = useState(answer?.rackHint || answer?.locationHint || "");
  const [cageNumber, setCageNumber] = useState(answer?.cageNumber || "");
  const [animalIdentifier, setAnimalIdentifier] = useState(answer?.animalIdentifier || "");
  const [note, setNote] = useState(answer?.note || "");
  const [subOption, setSubOption] = useState(answer?.subOption || "");
  const mobile = useIsMobileLayout();
  const [files, setFiles] = useState<SelectedPhoto[]>(() => initialFiles.map(selectableFile));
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
            {mobile ? (
              <>
                <MobileInspectionUpload
                  label="选择现场照片"
                  accept={photoTypes.join(",")}
                  disabled={files.length >= photoLimit}
                  multiple
                  onFiles={(batch) => {
                    const next = [...files];
                    let message = "";
                    for (const file of batch) {
                      const error = photoProblem(file, next.length);
                      if (error) {
                        message = error;
                        continue;
                      }
                      next.push(selectableFile(file));
                    }
                    setFiles(next);
                    setPhotoError(message);
                  }}
                />
                {files.length > 0 && (
                  <List aria-label="已选现场照片">
                    {files.map((file) => (
                      <List.Item
                        key={file.uid}
                        extra={
                          <>
                            <Button
                              type="link"
                              aria-label={`预览 ${file.name}`}
                              onClick={() => setPreview(URL.createObjectURL(file))}
                            >
                              预览
                            </Button>
                            <Button
                              danger
                              type="link"
                              aria-label={`移除 ${file.name}`}
                              onClick={() => {
                                setPhotoError("");
                                setFiles(files.filter((item) => item !== file));
                              }}
                            >
                              移除
                            </Button>
                          </>
                        }
                      >
                        <span style={{ overflowWrap: "anywhere" }}>{file.name}</span>
                      </List.Item>
                    ))}
                  </List>
                )}
              </>
            ) : (
              <Upload
                accept={photoTypes.join(",")}
                beforeUpload={(file, selected) => {
                  const issue = photoProblem(file, files.length + selected.indexOf(file));
                  setPhotoError(issue);
                  return issue ? Upload.LIST_IGNORE : false;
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
                maxCount={photoLimit}
                multiple
                onChange={({ fileList }) =>
                  setFiles(
                    fileList
                      .reduce<SelectedPhoto[]>((next, item) => {
                        if (item.originFileObj) next.push(item.originFileObj);
                        return next;
                      }, [])
                      .slice(0, photoLimit),
                  )
                }
              >
                <Button icon={<UploadOutlined aria-hidden />} disabled={files.length >= photoLimit}>
                  选择现场照片
                </Button>
              </Upload>
            )}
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
      <Image.PreviewGroup images={preview.images.map((image) => image.url)}>
        <div className="inspection-image-gallery" aria-label="参考图例列表">
          {preview.images.map((image, index) => (
            <figure key={image.url}>
              <Image
                alt={image.desc || `${preview.title}图例 ${index + 1}`}
                position={index}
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
