import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { ConfigProvider as MobileConfigProvider } from "antd-mobile";
import mobileZhCN from "antd-mobile/es/locales/zh-CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { memo, type PropsWithChildren, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { createButtonConfig, createTheme } from "../../../theme/visual-system.mjs";

import { useResolvedTheme } from "../../state/ui";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMobileMotion } from "../../hooks/useMobileMotion";
import { useMobileViewport } from "./mobileViewport";
import { OverlayExitContext } from "./useOverlayLayout";

dayjs.locale("zh-cn");

// Ant 6.7 mounts each click wave in a separate React root. When a responsive
// control is replaced, the delayed cleanup can run without its original host.
const wave = { disabled: true };

export function AntdProvider({ children }: PropsWithChildren) {
  const reducedMotion = useMobileMotion();
  // Ant 6.5 adds its motion providers on the first disabled-motion render. Install
  // them on mount so a later preference change cannot remount forms and lose drafts.
  const [motion, setMotion] = useState(false);
  // CSS and mobile motion respond immediately. Let the native Ant close
  // callbacks release focus and remove their panels before refreshing the
  // theme. Starting a theme render while a portal is retiring delays removal.
  const exiting = useRef(0);
  const afterExits = useRef<(() => void) | null>(null);
  const beginExit = useCallback(() => {
    exiting.current++;
    return () => {
      exiting.current--;
      if (exiting.current === 0) {
        afterExits.current?.();
        afterExits.current = null;
      }
    };
  }, []);
  useLayoutEffect(() => {
    if (!reducedMotion || exiting.current === 0) {
      setMotion(!reducedMotion);
      return;
    }
    // Exit cleanup runs during commit. Keep the theme work out of that frame.
    let frame: number | undefined;
    afterExits.current = () => {
      frame = requestAnimationFrame(() => setMotion(false));
    };
    return () => {
      afterExits.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [reducedMotion]);
  return (
    <OverlayExitContext.Provider value={beginExit}>
      <ThemedApp motion={motion}>{children}</ThemedApp>
    </OverlayExitContext.Provider>
  );
}

// While an exit defers the token update, a media change alone should not
// refresh the Ant contexts and render the whole workspace behind the drawer.
const ThemedApp = memo(function ThemedApp({ children, motion }: PropsWithChildren<{ motion: boolean }>) {
  const resolvedTheme = useResolvedTheme();
  const mobile = useIsMobileLayout();
  useMobileViewport(mobile);
  const config = useMemo(() => createTheme(resolvedTheme, { mobile, motion }), [mobile, motion, resolvedTheme]);
  const buttonConfig = useMemo(() => createButtonConfig(resolvedTheme), [resolvedTheme]);

  return (
    <ConfigProvider button={buttonConfig} componentSize="medium" locale={zhCN} theme={config} wave={wave}>
      <AntApp
        message={{ duration: 3, maxCount: 3 }}
        notification={{
          placement: mobile ? "top" : "topRight",
          // Leave room for a concurrent lightweight Message above the notice stack.
          top: mobile ? 96 : 80,
          stack: { threshold: 3 },
          pauseOnHover: true,
          classNames: { list: "app-notification-list" },
          styles: {
            root: {
              maxWidth: "calc(100vw - 32px)",
              maxHeight: mobile ? "calc(var(--cl-visual-height, 100dvh) - 120px)" : "calc(100dvh - 104px)",
              overflowY: "auto",
              overflowWrap: "anywhere",
            },
          },
        }}
      >
        <MobileConfigProvider locale={mobileZhCN}>{children}</MobileConfigProvider>
      </AntApp>
    </ConfigProvider>
  );
});
