import type { ButtonProps } from "antd";
import { useCallback, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ResponsiveButton as Button } from "./ResponsiveButton";

export type ActionTone = "primary" | "secondary" | "tertiary" | "destructive" | "icon";

type NativeButtonType = NonNullable<ButtonHTMLAttributes<HTMLButtonElement>["type"]>;

export type ActionButtonProps = Omit<ButtonProps, "danger" | "htmlType" | "type"> & {
  /** Compatible with native button call sites while rendering Ant Button. */
  type?: NativeButtonType;
  tone?: ActionTone;
  children: ReactNode;
};

export function ActionButton({ tone = "secondary", children, type = "button", ...props }: ActionButtonProps) {
  const buttonType = tone === "primary" ? "primary" : tone === "tertiary" || tone === "icon" ? "text" : "default";
  // The responsive renderer replaces the button at a breakpoint. Transfer
  // focus only when the outgoing action held it and nothing else took it.
  const restoreFocus = useRef(false);
  const current = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null);
  const trackFocus = useCallback((node: HTMLButtonElement | HTMLAnchorElement | null) => {
    if (!node) restoreFocus.current = document.activeElement === current.current;
    else if (restoreFocus.current && document.activeElement === document.body) node.focus({ preventScroll: true });
    current.current = node;
  }, []);
  return (
    <Button ref={trackFocus} danger={tone === "destructive"} htmlType={type} type={buttonType} {...props}>
      {children}
    </Button>
  );
}
