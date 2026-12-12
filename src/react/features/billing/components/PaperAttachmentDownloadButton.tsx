import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { type ButtonProps } from "antd";
import { useRef, useState } from "react";

import { useOperationFeedback } from "../../../hooks/useOperationFeedback";

export function PaperAttachmentDownloadButton({
  download,
  disabled,
  children = "下载纸质附件",
  ...buttonProps
}: Pick<ButtonProps, "aria-describedby" | "children" | "className" | "disabled" | "icon" | "type"> & {
  download?: () => Promise<string>;
}) {
  const feedback = useOperationFeedback();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);

  async function downloadPaperAttachment() {
    if (!download || disabled || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      const fileName = await download();
      feedback.success("纸质附件已开始下载", fileName);
    } catch (error) {
      feedback.error("纸质附件下载失败", error instanceof Error ? error.message : "请重试下载");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <Button
      {...buttonProps}
      disabled={disabled || !download}
      loading={pending}
      aria-busy={pending}
      onClick={() => void downloadPaperAttachment()}
    >
      {children}
    </Button>
  );
}
