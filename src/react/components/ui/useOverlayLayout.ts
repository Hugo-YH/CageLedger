import { createContext, useContext, useLayoutEffect, useState } from "react";

import { visualSystem } from "../../../theme/visual-system.mjs";

/** An Ant exit ends on afterClose, afterOpenChange(false), reopening or unmount. */
export const OverlayExitContext = createContext<(() => () => void) | null>(null);

export function isMobileViewport() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.(`(max-width: ${visualSystem.mobileBreakpoint - 1}px)`).matches)
  );
}

// Pick the renderer once per opening. Rotating a phone or resizing a tablet
// must not unmount an editor or reset an upload during its enter/leave motion.
export function useOverlayLayout(open: boolean) {
  const [mobile, setMobile] = useState<boolean | null>(() => (open ? isMobileViewport() : null));
  if (open && mobile === null) setMobile(isMobileViewport());
  const beginExit = useContext(OverlayExitContext);
  useLayoutEffect(() => {
    if (!open && mobile === false) return beginExit?.();
  }, [beginExit, mobile, open]);
  return { mobile: mobile ?? false, releaseLayout: () => setMobile(null) };
}
