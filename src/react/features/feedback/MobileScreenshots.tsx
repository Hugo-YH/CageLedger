import { UploadOutlined } from "@ant-design/icons";
import type { FeedbackAttachment } from "../../../contracts/feedback";
import { Button, ImageUploader, ImageViewer, List, SafeArea, type ImageUploaderRef } from "antd-mobile";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activateMobilePanel } from "../../components/ui/mobileOverlayFocus";
import {
  type ScreenshotProps,
  localScreenshot,
  screenshotLimit,
  screenshotMessage,
  screenshotTypes,
  validScreenshot,
} from "./feedbackScreenshots";

function ScreenshotPreview({ name, source }: { name: string; source: File | string }) {
  const [image, setImage] = useState("");
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const local = typeof source !== "string";
  useEffect(() => {
    if (image && local) return () => URL.revokeObjectURL(image);
  }, [image, local]);
  useEffect(() => {
    if (image && panel) return activateMobilePanel(panel, () => setImage(""));
  }, [image, panel]);
  return (
    <>
      <Button
        aria-label={`预览 ${name}`}
        color="primary"
        fill="none"
        onClick={() => {
          setFailed(false);
          setImage(typeof source === "string" ? source : URL.createObjectURL(source));
        }}
      >
        预览
      </Button>
      {image &&
        createPortal(
          <div
            className="feedback-image-preview"
            role="dialog"
            tabIndex={-1}
            aria-label={`截图预览 ${name}`}
            aria-modal="true"
            ref={setPanel}
          >
            <ImageViewer
              visible
              image={image}
              onClose={() => setImage("")}
              imageRender={(url, { ref }) => <img ref={ref} src={url} alt={name} onError={() => setFailed(true)} />}
            />
            <div className="feedback-image-actions">
              {failed && <div role="alert">截图加载失败，请关闭后重试。</div>}
              <Button color="primary" block onClick={() => setImage("")}>
                关闭预览
              </Button>
              <SafeArea position="bottom" />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function MobileScreenshots({ files, canAdd, canRemove, onFiles, onError }: ScreenshotProps) {
  const input = useRef<ImageUploaderRef>(null);
  const allowed = canAdd && files.length < screenshotLimit;
  useLayoutEffect(() => {
    input.current?.nativeElement?.setAttribute("aria-label", "选择截图");
  }, [allowed]);
  return (
    <div className="feedback-mobile-screenshots">
      {allowed && (
        <ImageUploader
          ref={input}
          multiple
          accept={screenshotTypes.join(",")}
          preview={false}
          deletable={false}
          beforeUpload={(file, batch) => {
            // Stage originals once. Only the feedback/comment write may start an upload.
            if (file === batch[0]) {
              const eligible = batch.filter(validScreenshot);
              const remaining = screenshotLimit - files.length;
              if (eligible.length !== batch.length) onError(screenshotMessage);
              else if (eligible.length > remaining) onError(`截图最多 ${screenshotLimit} 张，已忽略超出的图片。`);
              if (eligible.length) onFiles([...files, ...eligible.slice(0, remaining).map(localScreenshot)]);
            }
            return null;
          }}
          upload={(file) => Promise.resolve({ url: file.name })}
        >
          <span className="feedback-image-choose">
            <UploadOutlined aria-hidden />
            选择截图
          </span>
        </ImageUploader>
      )}
      <div className="feedback-image-limit">
        {files.length} / {screenshotLimit} 张 · PNG、JPEG、WebP，每张最多 10 MiB
      </div>
      {files.length > 0 && (
        <List aria-label="待提交截图">
          {files.map((file) => (
            <List.Item
              key={file.uid}
              extra={
                <>
                  {file.originFileObj && <ScreenshotPreview name={file.name} source={file.originFileObj} />}
                  {canRemove && (
                    <Button
                      color="danger"
                      fill="none"
                      aria-label={`移除 ${file.name}`}
                      onClick={() => onFiles(files.filter((item) => item.uid !== file.uid))}
                    >
                      移除
                    </Button>
                  )}
                </>
              }
            >
              {file.name}
            </List.Item>
          ))}
        </List>
      )}
    </div>
  );
}

export function MobileAttachments({ attachments }: { attachments: FeedbackAttachment[] }) {
  return (
    <List className="feedback-mobile-screenshots" header="附件">
      {attachments.map((file) => {
        // Only open authenticated application attachment routes. Markdown links
        // and external issue-tracker URLs must never be requested automatically.
        const local = file.url === "/api/feedback/attachments/" + encodeURIComponent(file.id);
        return (
          <List.Item
            key={file.id}
            description={`${Math.ceil(file.size / 1024)} KB`}
            extra={
              local && screenshotTypes.includes(file.mime) ? (
                <ScreenshotPreview name={file.name} source={file.url} />
              ) : null
            }
          >
            {local ? (
              <a href={file.url} target="_blank" rel="noreferrer">
                {file.name}
              </a>
            ) : (
              file.name
            )}
          </List.Item>
        );
      })}
    </List>
  );
}
