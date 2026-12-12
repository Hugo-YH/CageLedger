import { Image as DesktopImage } from "antd";
import {
  Button,
  Image as MobileImage,
  ImageViewer,
  SafeArea,
  type ImageViewerProps,
  type MultiImageViewerRef,
} from "antd-mobile";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { DialogActivityContext } from "../../state/dialogActivity";
import { activateMobilePanel } from "./mobileOverlayFocus";

type PictureProps = {
  src: string;
  alt: string;
  position?: number;
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: React.CSSProperties;
  loading?: "lazy" | "eager";
  decoding?: "async" | "auto" | "sync";
  fallback?: string;
  preview?: { src?: string; cover?: string; open?: boolean; onOpenChange?: (open: boolean) => void };
};

const Group = createContext<string[] | null>(null);

function PreviewGroup({ images, children }: { images: string[]; children: ReactNode }) {
  if (!useIsMobileLayout()) return <DesktopImage.PreviewGroup>{children}</DesktopImage.PreviewGroup>;
  // Only the caller's current preview URLs are eligible. Do not discover hidden
  // links from the page or derive original/download addresses from thumbnails.
  return <Group.Provider value={images}>{children}</Group.Provider>;
}

function PhoneViewer({
  images,
  initial,
  title,
  close,
}: {
  images: string[];
  initial: number;
  title: string;
  close: () => void;
}) {
  const [index, setIndex] = useState(initial);
  const [failures, setFailures] = useState<Set<number>>(new Set());
  const slider = useRef<MultiImageViewerRef>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(close);
  useLayoutEffect(() => {
    dismiss.current = close;
  }, [close]);
  useLayoutEffect(() => {
    if (panel.current) return activateMobilePanel(panel.current, () => dismiss.current());
  }, []);

  const select = (next: number) => {
    slider.current?.swipeTo(next);
    setIndex(next);
  };
  const multiple = images.length > 1;
  const imageRender: ImageViewerProps["imageRender"] = (image, { ref, index: frame }) => (
    <img
      src={image}
      draggable={false}
      alt=""
      ref={ref}
      onError={() => setFailures((previous) => new Set(previous).add(frame))}
    />
  );
  return createPortal(
    <div className="cl-mobile-viewer" ref={panel} role="dialog" aria-modal="true" aria-label="图片预览" tabIndex={-1}>
      {multiple ? (
        <ImageViewer.Multi
          ref={slider}
          visible
          images={images}
          defaultIndex={initial}
          onIndexChange={setIndex}
          onClose={close}
          imageRender={imageRender}
        />
      ) : (
        <ImageViewer visible image={images[0]} onClose={close} imageRender={imageRender} />
      )}
      {/* The viewer's mask is aria-hidden. Keep controls and the accessible caption outside. */}
      <div className="cl-mobile-viewer-actions">
        <div role="status">
          {failures.has(index)
            ? "图片加载失败，请关闭预览后重试"
            : multiple
              ? `第 ${index + 1} 张，共 ${images.length} 张`
              : title}
        </div>
        <div>
          {multiple && (
            <Button disabled={index === 0} onClick={() => select(index - 1)}>
              上一张
            </Button>
          )}
          <Button color="primary" onClick={close}>
            关闭预览
          </Button>
          {multiple && (
            <Button disabled={index >= images.length - 1} onClick={() => select(index + 1)}>
              下一张
            </Button>
          )}
        </div>
        <SafeArea position="bottom" />
      </div>
    </div>,
    document.body,
  );
}

function PhoneImage({ position, src, alt, preview, fallback, width, height, ...rest }: PictureProps) {
  const group = useContext(Group);
  const active = useContext(DialogActivityContext);
  const [opened, setOpened] = useState<string | null>(null);
  const source = preview?.src ?? src;
  const visible = preview?.open ?? opened === source;
  const close = useCallback(() => {
    setOpened(null);
    preview?.onOpenChange?.(false);
  }, [preview]);
  const grouped = group && position !== undefined && group[position] === source;
  return (
    <>
      {rest.style?.display !== "none" && (
        <Button
          className="cl-mobile-thumbnail"
          style={{ width: width ?? "100%" }}
          aria-haspopup="dialog"
          aria-label={`${preview?.cover ?? "预览"} ${alt}`}
          disabled={!source || !active}
          fill="none"
          onClick={() => {
            setOpened(source);
            preview?.onOpenChange?.(true);
          }}
        >
          <MobileImage
            {...rest}
            src={src}
            alt={alt}
            width="100%"
            height={height}
            fit={height ? "cover" : "contain"}
            fallback={fallback ? <img src={fallback} alt={alt} /> : <span>图片加载失败</span>}
          />
        </Button>
      )}
      {active && visible && source && (
        <PhoneViewer
          key={grouped ? group.length : 1}
          title={alt}
          images={grouped ? group : [source]}
          initial={grouped ? position : 0}
          close={close}
        />
      )}
    </>
  );
}

export function ResponsiveImage({ position, ...props }: PictureProps) {
  if (!useIsMobileLayout()) return <DesktopImage {...props} />;
  return <PhoneImage position={position} {...props} />;
}

ResponsiveImage.PreviewGroup = PreviewGroup;
