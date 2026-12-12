import { Button } from "antd-mobile";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { activateMobilePanel } from "./mobileOverlayFocus";

export type ConfirmOptions = {
  title: string;
  content: string;
  okText: string;
  cancelText: string;
  danger?: boolean;
  onOk?: () => Promise<void>;
  errorContent?: (error: unknown) => ReactNode;
};

export function MobileConfirmBody({
  options,
  complete,
  isOpen,
}: {
  options: ConfirmOptions;
  complete: (confirmed: boolean) => void;
  isOpen: () => boolean;
}) {
  const [content, setContent] = useState<ReactNode>(options.content);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const cancel = useCallback(() => {
    if (!busy.current) complete(false);
  }, [complete]);
  const activate = useCallback(
    (body: HTMLDivElement | null) => {
      const panel = body?.closest<HTMLElement>('[role="dialog"]');
      if (!panel) return;
      panel.tabIndex = -1;
      return activateMobilePanel(panel, cancel);
    },
    [cancel],
  );

  async function submit() {
    if (busy.current || !isOpen()) return;
    busy.current = true;
    setPending(true);
    try {
      await options.onOk?.();
      complete(true);
    } catch (error) {
      if (!isOpen()) return;
      setContent(options.errorContent?.(error) ?? "操作失败，请重试");
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <div ref={activate}>
      <div aria-live="polite">{content}</div>
      <div className="cl-mobile-confirm-actions">
        <Button block disabled={pending} onClick={cancel}>
          {options.cancelText}
        </Button>
        <Button
          block
          color={options.danger ? "danger" : "primary"}
          loading={pending}
          loadingText="处理中"
          onClick={submit}
        >
          {options.okText}
        </Button>
      </div>
    </div>
  );
}
