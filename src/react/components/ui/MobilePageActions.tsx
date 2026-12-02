import { MoreOutlined } from "@ant-design/icons";
import { Button, Dropdown, Spin } from "antd";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type MobilePageAction = {
  key: string;
  label: ReactNode;
  icon: ReactElement;
  onClick: (trigger: HTMLElement) => void;
  disabled?: boolean;
  loading?: boolean;
  danger?: boolean;
};

export function MobilePageActions({
  actions,
  label,
  iconOnly = false,
  context,
}: {
  actions: MobilePageAction[];
  label: string;
  iconOnly?: boolean;
  context?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const items = actions.map((action) => ({
    "aria-busy": action.loading,
    key: action.key,
    label: action.label,
    icon: action.loading ? <Spin size="small" /> : action.icon,
    danger: action.danger,
    disabled: action.disabled || action.loading,
  }));

  useLayoutEffect(() => {
    if (open || !restoreFocus.current) return;
    restoreFocus.current = false;
    trigger.current?.focus({ preventScroll: true });
  }, [open]);

  function closeWithEscape(event: KeyboardEvent<HTMLElement>) {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    restoreFocus.current = true;
    setOpen(false);
  }

  return createPortal(
    <Dropdown
      // Move keyboard focus into the menu only after the user opens it.
      // eslint-disable-next-line jsx-a11y/no-autofocus
      autoFocus
      classNames={{ root: "app-mobile-page-actions-menu", item: "app-mobile-page-actions-item" }}
      destroyOnHidden
      menu={{
        "aria-label": label,
        className: "app-mobile-page-actions-list",
        onKeyDownCapture: closeWithEscape,
        items: context
          ? [
              {
                type: "group",
                label: <div className="app-mobile-page-actions-context">{context}</div>,
                children: items,
              },
            ]
          : items,
        onClick: ({ key }) => {
          const action = actions.find((item) => item.key === key);
          const button = trigger.current;
          if (!button || !action || action.disabled || action.loading) return;
          setOpen(false);
          button.focus({ preventScroll: true });
          action.onClick(button);
        },
      }}
      onOpenChange={setOpen}
      open={open}
      placement="topLeft"
      trigger={["click"]}
    >
      <Button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="本页操作"
        data-icon-only={iconOnly || undefined}
        data-ui="mobile-page-actions"
        icon={<MoreOutlined aria-hidden />}
        onKeyDownCapture={closeWithEscape}
        ref={trigger}
        shape={iconOnly ? "circle" : "round"}
      >
        {iconOnly ? null : "本页操作"}
      </Button>
    </Dropdown>,
    document.body,
  );
}
