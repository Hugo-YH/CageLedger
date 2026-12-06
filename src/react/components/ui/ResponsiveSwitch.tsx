import { ConfigProvider, Switch } from "antd";
import { Switch as MobileSwitch } from "antd-mobile";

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
  if (!mobile) return <Switch id={id} checked={checked} disabled={disabled} onChange={onChange} {...aria} />;

  const inactive = disabled ?? componentDisabled;
  return (
    <span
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
