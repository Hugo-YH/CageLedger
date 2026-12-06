import type { Button } from "antd";
import { useCallback, useEffect, useId, useRef, useState } from "react";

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
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [visible, close]);
  return { visible, open: () => setVisible(true), close, trigger, panelId };
}
