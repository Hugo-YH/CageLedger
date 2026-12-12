import { Button } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Modal } from "./Modal";
import { Popover, Typography } from "antd";
import { useState, type ReactNode } from "react";

/** Make clipped values readable on touch screens without adding icons to every row. */
export function CellText({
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
  const content: ReactNode = (
    <Typography.Paragraph
      style={{ maxWidth: "min(320px, calc(100vw - 64px))", overflowWrap: "anywhere", marginBottom: 0 }}
      copyable={copyable ? { text: fullText, tooltips: [copyLabel, "已复制"] } : false}
    >
      {fullText}
    </Typography.Paragraph>
  );
  if (!copyable && fullText === text && (text.length <= 8 || /^[\d-]+$/.test(text))) {
    return <span className="table-cell-text">{text}</span>;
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
  return (
    <Popover content={content} open={open} onOpenChange={setOpen} trigger="click">
      <span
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
    </Popover>
  );
}
