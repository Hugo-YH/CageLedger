import { Button } from "antd";
import type { ButtonProps } from "antd";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

type ButtonRef = React.ComponentRef<typeof Button>;

export function MobileFieldTrigger({ children, ...props }: ButtonProps & { ref?: React.Ref<ButtonRef> }) {
  return (
    <Button
      block
      aria-haspopup="dialog"
      data-ui="mobile-field-trigger"
      styles={{ content: { overflow: "hidden", textOverflow: "ellipsis" } }}
      {...props}
    >
      {children}
    </Button>
  );
}

export function MobileFieldPopup({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: (getContainer: () => HTMLElement) => React.ReactNode;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!container) return;
    // The mobile wheel and picker header expose button roles without a tab stop.
    const addTabStops = () => {
      for (const element of container.querySelectorAll<HTMLElement>('[role="button"]:not([tabindex])')) {
        if (element.closest('[aria-hidden="true"]') || element.getAttribute("aria-disabled") === "true") continue;
        element.tabIndex = 0;
      }
    };
    addTabStops();
    container.focus({ preventScroll: true });
    const observer = new MutationObserver(addTabStops);
    observer.observe(container, { childList: true, subtree: true });
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (
        (event.key === "Enter" || event.key === " ") &&
        target.matches('[role="button"]:not(button):not([aria-disabled="true"])')
      ) {
        event.preventDefault();
        event.stopPropagation();
        target.click();
      }
      if (event.key !== "Tab") return;
      const controls = [...container.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')].filter(
        (element) => element.getClientRects().length && !element.closest('[aria-hidden="true"]'),
      );
      const first = controls[0];
      const last = controls.at(-1);
      if ((event.shiftKey && (target === first || target === container)) || (!event.shiftKey && target === last)) {
        event.preventDefault();
        event.stopPropagation();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    container.addEventListener("keydown", onKeyDown);
    return () => {
      observer.disconnect();
      container.removeEventListener("keydown", onKeyDown);
    };
  }, [container]);

  return createPortal(
    <div
      id={id}
      ref={setContainer}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-ui="mobile-field-popup"
    >
      {container ? children(() => container) : null}
    </div>,
    document.body,
  );
}
