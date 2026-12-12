import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Typography } from "antd";
import { useRef, useState } from "react";
import { Modal } from "../../../components/ui/Modal";
import { isMobileViewport } from "../../../components/ui/useOverlayLayout";

import type { SettlementNoticeEmail } from "../../../../domain/settlementNotice";
import { copyTextToClipboard } from "../../../utils/clipboard";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useLatestRequest } from "../../../hooks/useLatestRequest";

export function SettlementNoticeModal({
  email,
  pending,
  confirmed,
  error,
  onConfirm,
  onCopied,
  onCancel,
  onRefresh,
}: {
  email: SettlementNoticeEmail;
  pending: boolean;
  confirmed: boolean;
  error?: string;
  onConfirm: () => Promise<SettlementNoticeEmail | null>;
  onCopied: () => void;
  onCancel: () => void;
  onRefresh?: () => void;
}) {
  const feedback = useOperationFeedback();
  const confirmation = useLatestRequest();
  const inFlight = useRef(false);
  const [copying, setCopying] = useState(false);
  const [mobile] = useState(isMobileViewport);

  async function confirmAndCopy() {
    if (inFlight.current || pending || onRefresh) return;
    const isCurrent = confirmation.begin();
    if (!isCurrent()) return;
    inFlight.current = true;
    setCopying(true);
    try {
      const verified = confirmed ? email : await onConfirm();
      if (!verified || !isCurrent()) return;
      const copied = await copyTextToClipboard(`${verified.subject}\n\n${verified.body}`);
      if (!isCurrent()) return;
      if (copied) onCopied();
      else feedback.message.error("结算已发起，请点击复制邮件，或手动选择正文复制。");
    } finally {
      inFlight.current = false;
      if (isCurrent()) setCopying(false);
    }
  }

  const confirm = (
    <Button
      block={mobile}
      icon={<ActionIcon name="copy" />}
      disabled={Boolean(onRefresh)}
      loading={pending || copying}
      type="primary"
      onClick={() => void confirmAndCopy()}
    >
      {confirmed ? "复制邮件" : "确认并复制"}
    </Button>
  );
  return (
    <Modal
      closable
      footer={mobile ? confirm : null}
      open
      rootClassName="app-modal-root settlement-notice-modal"
      title={
        <div className="settlement-notice-head">
          <Typography.Text className="settlement-notice-subject" strong>
            {email.subject}
          </Typography.Text>
          {!mobile && confirm}
        </div>
      }
      width={720}
      onCancel={onCancel}
    >
      {error ? (
        <Alert
          role="alert"
          type="error"
          showIcon
          title={error}
          action={
            onRefresh ? (
              <Button loading={pending} onClick={onRefresh}>
                重新读取通知
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <pre aria-label="邮件正文" className="settlement-notice-body">
        {email.body}
      </pre>
    </Modal>
  );
}
