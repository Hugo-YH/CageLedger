import { registerMobileOverlay } from "./mobileOverlayHistory";
import { retainMobileViewport } from "./mobileViewport";

const selector =
  "button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]";

function focusable(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (node) => node.tabIndex >= 0 && !node.closest('[inert],[aria-hidden="true"]') && node.getClientRects().length,
  );
}

/** Keep keyboard interaction inside the active layer. Picker and menu portals
 * own their own key events and must be dismissed before the editor. */
export function activateMobilePanel(panel: HTMLElement, dismiss: () => void) {
  panel.closest('[role="dialog"]')?.setAttribute("aria-modal", "true");
  const previous = document.activeElement;
  const layer = registerMobileOverlay(dismiss);
  const releaseViewport = retainMobileViewport();
  if (!panel.contains(previous)) panel.focus({ preventScroll: true });
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || !layer.top()) return;
    if (
      event.target instanceof Node &&
      !panel.contains(event.target) &&
      event.target !== document.body &&
      event.target !== document
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === "Tab") {
      const choices = focusable(panel);
      const first = choices[0];
      const last = choices.at(-1);
      if (
        !choices.includes(document.activeElement as HTMLElement) ||
        document.activeElement === (event.shiftKey ? first : last)
      ) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? panel).focus();
      }
    }
  };
  document.addEventListener("keydown", onKey);
  return () => {
    document.removeEventListener("keydown", onKey);
    releaseViewport();
    if (
      layer.top() &&
      previous instanceof HTMLElement &&
      previous.isConnected &&
      !previous.closest("[inert]") &&
      (panel.contains(document.activeElement) || document.activeElement === document.body)
    ) {
      previous.focus({ preventScroll: true });
    }
    layer.dispose();
  };
}
