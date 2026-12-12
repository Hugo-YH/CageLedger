import { useLayoutEffect } from "react";

const resizeSubscribers = new Set<() => void>();

function resize() {
  for (const listener of resizeSubscribers) listener();
}

/** Sticky toolbars and the mobile shell share a single pair of resize listeners. */
export function observeViewportResize(listener: () => void) {
  const viewport = window.visualViewport;
  if (!resizeSubscribers.size) {
    window.addEventListener("resize", resize);
    viewport?.addEventListener("resize", resize);
  }
  resizeSubscribers.add(listener);
  return () => {
    resizeSubscribers.delete(listener);
    if (!resizeSubscribers.size) {
      window.removeEventListener("resize", resize);
      viewport?.removeEventListener("resize", resize);
    }
  };
}

function revealFocusedField(top: number, height: number) {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !field.matches('input,textarea,[contenteditable="true"]')) return;
  const bounds = field.getBoundingClientRect();
  if (!bounds.height || !bounds.width) return;
  const body = field.closest(".cl-mobile-panel-body")?.getBoundingClientRect();
  const upper = Math.max(top, body?.top ?? top);
  const lower = Math.min(top + height, body?.bottom ?? top + height);
  if (bounds.top < upper || bounds.bottom > lower) {
    field.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
  }
}

function observeMobileScreen() {
  const root = document.documentElement.style;
  const viewport = window.visualViewport;
  let frame = 0;
  let checkFocus = false;
  const measure = () => {
    frame = 0;
    // The user's zoom/pan should not trigger reflow or move their reading position.
    if (viewport && viewport.scale !== 1) {
      checkFocus = false;
      return;
    }
    const height = viewport?.height ?? window.innerHeight;
    const top = viewport?.offsetTop ?? 0;
    if (height <= 0) return;
    const offset = Math.max(0, window.innerHeight - height - top);
    root.setProperty("--cl-visual-height", `${height}px`);
    root.setProperty("--cl-visual-offset", `${offset}px`);
    if (checkFocus) revealFocusedField(top, height);
    checkFocus = false;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const refit = () => {
    checkFocus = true;
    schedule();
  };
  const stopResize = observeViewportResize(refit);
  // Panning the visual viewport adjusts fixed sheets but must not hijack manual scrolling.
  viewport?.addEventListener("scroll", schedule);
  document.addEventListener("focusin", refit);
  measure();
  return () => {
    stopResize();
    viewport?.removeEventListener("scroll", schedule);
    document.removeEventListener("focusin", refit);
    cancelAnimationFrame(frame);
    root.removeProperty("--cl-visual-height");
    root.removeProperty("--cl-visual-offset");
  };
}

let owners = 0;
let stop: (() => void) | undefined;

/** Keep an existing mobile editor fitted across a landscape breakpoint change. */
export function retainMobileViewport() {
  owners += 1;
  if (owners === 1) stop = observeMobileScreen();
  return () => {
    owners -= 1;
    if (owners === 0) {
      stop?.();
      stop = undefined;
    }
  };
}

export function useMobileViewport(mobile: boolean) {
  useLayoutEffect(() => {
    if (mobile) return retainMobileViewport();
  }, [mobile]);
}
