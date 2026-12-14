import { useCallback } from "react";
import { visualSystem } from "../../theme/visual-system.mjs";
import { observeViewportResize } from "../components/ui/mobileViewport";

type ScrollScope = {
  bars: Set<HTMLElement>;
  padding: string;
  offset: string;
  tableInset: string;
};
const scopes = new Map<HTMLElement, ScrollScope>();

function scrollOwner(element: HTMLElement): HTMLElement {
  let parent = element.parentElement;
  while (parent && parent !== document.body) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
    parent = parent.parentElement;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

/** Resize-driven only: scrolling itself is handled by CSS, without React updates. */
export function useCommandBarSticky(requested: boolean) {
  return useCallback(
    (bar: HTMLElement | null) => {
      if (!bar || !requested) return;
      const owner = scrollOwner(bar);
      let scope = scopes.get(owner);
      if (!scope) {
        scope = {
          bars: new Set(),
          padding: owner.style.scrollPaddingTop,
          offset: owner.style.getPropertyValue("--cl-workspace-toolbar-offset"),
          tableInset: owner.style.getPropertyValue("--cl-table-sticky-inset"),
        };
        scopes.set(owner, scope);
      }
      scope.bars.add(bar);
      const originalInset = bar.style.getPropertyValue("--cl-command-bar-sticky-inset");
      let frame = 0;
      const measure = () => {
        const viewportHeight = Math.min(
          window.visualViewport?.height ?? innerHeight,
          owner.clientHeight || innerHeight,
        );
        // Read each rectangle once before changing sticky attributes or CSS variables.
        // Sticky positioning changes the origin but not the toolbar's border-box height.
        const eligible = [...scope.bars]
          .map((item) => ({ item, rect: item.getBoundingClientRect() }))
          .filter(({ rect }) => {
            return rect.width > 0 && rect.height > 0 && viewportHeight > 500 && rect.height <= viewportHeight * 0.25;
          });
        // A nested editing/selection area takes precedence over an outer page bar.
        eligible.sort((a, b) => (a.item.compareDocumentPosition(b.item) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        const active = eligible.at(-1);
        // Sticky top is relative to the padded scrollport. Align the desktop
        // toolbar with its edge so scrolled row actions cannot peek through.
        const ownerPadding = parseFloat(getComputedStyle(owner).paddingTop) || 0;
        const inset =
          window.innerWidth >= visualSystem.mobileBreakpoint ? -ownerPadding : Math.max(0, 8 - ownerPadding);
        for (const item of scope.bars) {
          const sticky = String(item === active?.item);
          if (item.dataset.sticky !== sticky) item.dataset.sticky = sticky;
          item.style.setProperty("--cl-command-bar-sticky-inset", `${inset}px`);
        }
        // Navigation gets breathing room. A sticky table head must sit flush.
        const barHeight = active?.rect.height ?? 0;
        const height = active ? barHeight + ownerPadding + inset + 8 : 0;
        if (height) {
          owner.style.setProperty("--cl-table-sticky-inset", `${barHeight + inset}px`);
          owner.style.setProperty("--cl-workspace-toolbar-offset", `${height}px`);
          owner.style.scrollPaddingTop = `${height}px`;
        } else {
          owner.style.setProperty("--cl-table-sticky-inset", scope.tableInset);
          owner.style.setProperty("--cl-workspace-toolbar-offset", scope.offset);
          owner.style.scrollPaddingTop = scope.padding;
        }
      };
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
      };
      const observer = new ResizeObserver(schedule);
      observer.observe(bar);
      observer.observe(owner);
      const stopResize = observeViewportResize(schedule);
      measure();
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        stopResize();
        scope.bars.delete(bar);
        delete bar.dataset.sticky;
        if (originalInset) bar.style.setProperty("--cl-command-bar-sticky-inset", originalInset);
        else bar.style.removeProperty("--cl-command-bar-sticky-inset");
        if (scope.bars.size) measure();
        else {
          owner.style.setProperty("--cl-table-sticky-inset", scope.tableInset);
          owner.style.setProperty("--cl-workspace-toolbar-offset", scope.offset);
          owner.style.scrollPaddingTop = scope.padding;
          scopes.delete(owner);
        }
      };
    },
    [requested],
  );
}
