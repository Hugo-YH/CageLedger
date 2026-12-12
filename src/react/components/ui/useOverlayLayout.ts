import { useState } from "react";

import { visualSystem } from "../../../theme/visual-system.mjs";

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
  return { mobile: mobile ?? false, releaseLayout: () => setMobile(null) };
}
