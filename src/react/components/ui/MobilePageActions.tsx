import { MoreOutlined } from "@ant-design/icons";
import { FloatButton } from "antd";
import { ActionSheet, DotLoading } from "antd-mobile";
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ResponsiveButton } from "./ResponsiveButton";
import { registerMobileOverlay } from "./mobileOverlayHistory";

export type MobilePageAction = {
  key: string;
  label: ReactNode;
  icon: ReactElement;
  onClick: (trigger: HTMLElement) => void;
  disabled?: boolean;
  loading?: boolean;
  danger?: boolean;
  pressed?: boolean;
};

interface SheetProps {
  actions: MobilePageAction[];
  label: string;
  context?: ReactNode;
}

// ActionSheet supplies role=option without a focus target or a keyboard model.
// Bind the menu to this instance only, including the library's cancel action.
function SheetHeader({
  actions,
  label,
  context,
  visible,
  menuId,
  close,
}: SheetProps & { visible: boolean; menuId: string; close: () => void }) {
  const header = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = header.current?.closest<HTMLElement>(".adm-action-sheet");
    if (!menu) return;
    menu.inert = !visible;
    if (!visible) return;
    menu.id = menuId;
    menu.setAttribute("role", "menu");
    const items = [...menu.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]')];
    items.forEach((item, index) => {
      item.setAttribute("role", "menuitem");
      item.tabIndex = -1;
      if (actions[index]?.loading) item.setAttribute("aria-busy", "true");
      else item.removeAttribute("aria-busy");
      if (actions[index]?.pressed) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    });
    const enabled = items.filter((item) => item.getAttribute("aria-disabled") !== "true");
    if (!enabled.some((item) => item === document.activeElement)) enabled[0]?.focus({ preventScroll: true });
    function onKeyDown(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const index = enabled.findIndex((item) => item === document.activeElement);
      const size = enabled.length;
      if (event.key === "Escape") {
        close();
      } else if (event.key === " " || event.key === "Enter") {
        const current = enabled[index];
        if (!current) return;
        // The cancel label wraps an anchor. Regular items are anchors.
        (current.querySelector("a") ?? current).click();
      } else {
        const next: Record<string, number> = {
          ArrowDown: (index + 1) % size,
          ArrowUp: (index + size - 1) % size,
          Tab: (index + size + (event.shiftKey ? -1 : 1)) % size,
          Home: 0,
          End: size - 1,
        };
        if (!Object.hasOwn(next, event.key)) return;
        enabled[next[event.key]]?.focus();
      }
      event.preventDefault();
      event.stopPropagation();
    }
    menu.addEventListener("keydown", onKeyDown);
    return () => menu.removeEventListener("keydown", onKeyDown);
  }, [actions, visible, close, menuId]);
  return (
    <div ref={header} className="mobile-command-sheet-header">
      <strong>{label}</strong>
      {context}
    </div>
  );
}

export function MobileActionMenu({
  actions,
  label,
  context,
  floating = false,
  buttonLabel,
  disabled,
  loading,
  icon,
}: SheetProps & {
  floating?: boolean;
  buttonLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    const overlay = registerMobileOverlay(close);
    return () => overlay.dispose();
  }, [open, close]);
  const triggerProps = {
    "aria-expanded": open,
    "aria-controls": open ? menuId : undefined,
    "aria-haspopup": "menu" as const,
    icon: icon ?? <MoreOutlined aria-hidden />,
    onClick: () => setOpen(!open),
  };
  return (
    <>
      {floating ? (
        <FloatButton
          {...triggerProps}
          aria-label="本页操作"
          data-ui="mobile-page-actions"
          className="app-mobile-page-actions-trigger"
          style={{ zIndex: "var(--z-float)" }}
          styles={{ icon: { color: "var(--primary-text)" } }}
          ref={(button) => {
            trigger.current = button;
          }}
        />
      ) : (
        <ResponsiveButton {...triggerProps} aria-label={label} disabled={disabled} loading={loading} ref={trigger}>
          {buttonLabel ?? "更多"}
        </ResponsiveButton>
      )}
      <ActionSheet
        visible={open}
        destroyOnClose
        safeArea
        aria-label={label}
        className="mobile-command-sheet"
        popupClassName="mobile-command-popup"
        extra={
          <SheetHeader actions={actions} label={label} context={context} visible={open} menuId={menuId} close={close} />
        }
        cancelText="取消"
        onClose={close}
        actions={actions.map((action) => ({
          key: action.key,
          text: (
            <span className="mobile-command-sheet-action">
              <span aria-hidden>{action.loading ? <DotLoading color="currentColor" /> : action.icon}</span>
              {action.label}
            </span>
          ),
          disabled: action.disabled || action.loading,
          danger: action.danger,
          bold: action.pressed,
        }))}
        onAction={({ key }) => {
          const action = actions.find((item) => item.key === key);
          const button = trigger.current;
          if (!open || !button || !action || action.disabled || action.loading) return;
          close();
          action.onClick(button);
        }}
      />
    </>
  );
}

export function MobilePageActions(props: SheetProps) {
  if (!props.actions.some((action) => !action.disabled && !action.loading)) return null;
  return createPortal(<MobileActionMenu {...props} floating />, document.body);
}
