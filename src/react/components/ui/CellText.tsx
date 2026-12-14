import { Button } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Modal } from "./Modal";
import { Popover, Typography } from "antd";
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Make clipped values readable on touch screens without adding icons to every row. */
export const CellText = memo(function CellText({
  text,
  fullText = text,
  copyable = false,
  copyLabel = "复制编号",
}: {
  text: string;
  fullText?: string;
  copyable?: boolean;
  copyLabel?: string;
}) {
  const mobile = useIsMobileLayout();
  const [open, setOpen] = useState(false);
  // A long page can have hundreds of copyable values. Mount Ant's trigger and portal only for a visited cell.
  const [visited, setVisited] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (visited) trigger.current?.focus({ preventScroll: true });
  }, [visited]);
  const content: ReactNode = (visited || open) && (
    <Typography.Paragraph
      style={{ maxWidth: "min(320px, calc(100vw - 64px))", overflowWrap: "anywhere", marginBottom: 0 }}
      copyable={copyable ? { text: fullText, tooltips: [copyLabel, "已复制"] } : false}
    >
      {fullText}
    </Typography.Paragraph>
  );
  if (!copyable && fullText === text && (text.length <= (mobile ? 8 : 6) || /^[\d-]+$/.test(text))) {
    return (
      <span className="table-cell-text" title={fullText}>
        {text}
      </span>
    );
  }
  if (mobile)
    return (
      <>
        <Button
          className="mobile-cell-text"
          fill="none"
          aria-label={`查看完整内容：${fullText}`}
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          {text}
        </Button>
        {open && (
          <Modal open title="完整内容" onCancel={() => setOpen(false)} footer={null}>
            {content}
          </Modal>
        )}
      </>
    );
  const value = (
    <span
      ref={trigger}
      onClick={
        visited
          ? undefined
          : () => {
              setVisited(true);
              setOpen(true);
            }
      }
      className="table-cell-text"
      role="button"
      tabIndex={0}
      aria-label={`查看完整内容：${fullText}`}
      aria-expanded={open}
      title={fullText}
      style={{ cursor: "pointer" }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setVisited(true);
          setOpen(true);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
        }
      }}
    >
      {text}
    </span>
  );
  return visited ? (
    <Popover content={content} open={open} onOpenChange={setOpen} trigger="click">
      {value}
    </Popover>
  ) : (
    value
  );
});
