import { visualSystem } from "../../theme/visual-system.mjs";
import { useMediaQuery } from "./useMediaQuery";

const MOBILE_BREAKPOINT = `(max-width: ${visualSystem.mobileBreakpoint - 1}px)`;

export function useIsMobileLayout() {
  return useMediaQuery(MOBILE_BREAKPOINT);
}
