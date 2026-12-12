import type { Button } from "antd";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { registerMobileOverlay } from "../components/ui/mobileOverlayHistory";

export function useMobileFieldPopup() {
  const [visible, setVisible] = useState(false);
  const trigger = useRef<React.ComponentRef<typeof Button>>(null);
  const panelId = useId();
  const close = useCallback(() => {
    setVisible(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!visible) return;
    const layer = registerMobileOverlay(close);
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !layer.top()) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => {
      layer.dispose();
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [visible, close]);
  function openFrom(element: HTMLButtonElement) {
    trigger.current = element;
    setVisible(true);
  }
  return { visible, open: () => setVisible(true), openFrom, close, trigger, panelId };
}
