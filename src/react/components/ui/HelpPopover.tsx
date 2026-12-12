import { ResponsiveButton as Button } from "./ResponsiveButton";
import { Popover, type PopoverProps } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { useState, type KeyboardEvent, type ReactNode } from "react";

export function HelpPopover({
  label,
  children,
  inFieldLabel = false,
  placement = "bottom",
}: {
  label: string;
  children: ReactNode;
  inFieldLabel?: boolean;
  placement?: PopoverProps["placement"];
}) {
  const [open, setOpen] = useState(false);
  const triggerProps = {
    "aria-label": label,
    "aria-expanded": open,
    className: "app-help-button",
    onBlur: () => setOpen(false),
  };
  const icon = <QuestionCircleOutlined aria-hidden />;

  function closeOnEscape(event: KeyboardEvent) {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <Popover
      content={children}
      title={label}
      trigger={["hover", "click"]}
      placement={placement}
      open={open}
      onOpenChange={setOpen}
      styles={{ root: { maxWidth: "min(384px, 100vw)" }, container: { marginInline: 12 } }}
    >
      {inFieldLabel ? (
        // A field label cannot contain a second labelable form control.
        <span
          {...triggerProps}
          role="button"
          tabIndex={0}
          onClick={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            closeOnEscape(event);
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpen((visible) => !visible);
            }
          }}
        >
          {icon}
        </span>
      ) : (
        <Button {...triggerProps} icon={icon} onKeyDown={closeOnEscape} shape="circle" size="small" type="text" />
      )}
    </Popover>
  );
}
