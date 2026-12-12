import { ConfigProvider, Switch } from "antd";
import { Switch as MobileSwitch } from "antd-mobile";
import { useEffect, useRef } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

interface Props extends React.AriaAttributes {
  id?: string;
  checked?: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}

export function ResponsiveSwitch({ id, checked, disabled, onChange, ...aria }: Props) {
  const mobile = useIsMobileLayout();
  const { componentDisabled } = ConfigProvider.useConfig();
  const wrapper = useRef<HTMLSpanElement>(null);
  const inactive = disabled ?? componentDisabled;
  useEffect(() => {
    // Only desktop Switch renders a labelable button. Forward mobile label
    // activation to the same focusable switch used by touch and keyboard.
    const root = wrapper.current;
    if (!mobile || inactive || !id || !root) return;
    const labels = Array.from(root.ownerDocument.querySelectorAll("label[for]")).filter(
      (label) => label.getAttribute("for") === id,
    );
    const activate = (event: Event) => {
      if (event.defaultPrevented || (event.target instanceof Node && root.contains(event.target))) return;
      const control = root.querySelector<HTMLElement>('[role="switch"]');
      control?.focus();
      control?.click();
    };
    labels.forEach((label) => label.addEventListener("click", activate));
    return () => labels.forEach((label) => label.removeEventListener("click", activate));
  }, [id, inactive, mobile]);

  if (!mobile) return <Switch id={id} checked={checked} disabled={disabled} onChange={onChange} {...aria} />;

  return (
    <span
      ref={wrapper}
      id={id}
      role="presentation"
      data-ui="mobile-switch"
      data-status={aria["aria-invalid"] ? "error" : undefined}
      onKeyDown={(event) => {
        if (inactive || (event.key !== " " && event.key !== "Enter") || !(event.target instanceof HTMLElement)) return;
        event.preventDefault();
        event.target.click();
      }}
    >
      <MobileSwitch
        checked={checked}
        disabled={inactive}
        onChange={onChange}
        tabIndex={inactive ? -1 : 0}
        style={{
          "--height": "var(--cl-action-height-mobile)",
          "--width": "calc(var(--cl-action-height-mobile) * 1.45)",
        }}
        {...aria}
      />
    </span>
  );
}
