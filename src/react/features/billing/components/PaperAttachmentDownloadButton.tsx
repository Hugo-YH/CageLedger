import { Button } from "antd";
import { useRef, useState } from "react";

import { useOperationFeedback } from "../../../hooks/useOperationFeedback";

export function PaperAttachmentDownloadButton({
  download,
  disabled,
}: {
  download: () => Promise<string>;
  disabled?: boolean;
}) {
  const feedback = useOperationFeedback();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);

  async function downloadPaperAttachment() {
    if (inFlight.current) return;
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
    <Button disabled={disabled} loading={pending} onClick={() => void downloadPaperAttachment()}>
      下载纸质附件
    </Button>
  );
}
