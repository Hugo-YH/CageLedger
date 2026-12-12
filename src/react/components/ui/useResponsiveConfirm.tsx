import { App } from "antd";
import { Dialog } from "antd-mobile";
import { useCallback, useContext, useLayoutEffect, useRef } from "react";

import { DialogActivityContext } from "../../state/dialogActivity";
import { MobileConfirmBody, type ConfirmOptions } from "./MobileConfirmBody";
import "./mobileRender";
import { isMobileViewport } from "./useOverlayLayout";

/** Unmount, session change and browser back always default to cancellation. */
function requestMobileConfirmation(options: ConfirmOptions) {
  let resolve!: (confirmed: boolean) => void;
  const result = new Promise<boolean>((finish) => {
    resolve = finish;
  });
  let settled = false;
  const complete = (confirmed: boolean) => {
    if (settled) return;
    settled = true;
    resolve(confirmed);
    dialog.close();
  };
  const dialog = Dialog.show({
    title: options.title,
    "aria-label": options.title,
    className: "cl-mobile-confirm",
    content: <MobileConfirmBody options={options} complete={complete} isOpen={() => !settled} />,
    closeOnMaskClick: false,
    afterClose: () => {
      settled = true;
      resolve(false);
    },
  });
  return { result, cancel: () => complete(false) };
}

export function useResponsiveConfirm(enabled = true) {
  const { modal } = App.useApp();
  const active = useContext(DialogActivityContext) && enabled;
  const prompt = useRef<ReturnType<typeof requestMobileConfirmation> | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    return () => {
      prompt.current?.cancel();
      prompt.current = null;
    };
  }, [active]);

  return useCallback(
    async (options: ConfirmOptions) => {
      if (!active || prompt.current) return false;
      if (isMobileViewport()) {
        const current = requestMobileConfirmation(options);
        prompt.current = current;
        try {
          return await current.result;
        } finally {
          if (prompt.current === current) prompt.current = null;
        }
      }
      const { danger, errorContent, onOk, ...common } = options;
      const dialog = modal.confirm({
        ...common,
        okButtonProps: danger ? { danger: true } : undefined,
        onOk: onOk
          ? async () => {
              try {
                await onOk();
              } catch (error) {
                if (errorContent) dialog.update({ content: errorContent(error) });
                throw error;
              }
            }
          : undefined,
      });
      return Boolean(await dialog);
    },
    [active, modal],
  );
}
