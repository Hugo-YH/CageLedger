import { Button, ConfigProvider } from "antd";
import { Button as MobileButton, DotLoading, type ButtonProps as MobileButtonProps, type ButtonRef } from "antd-mobile";
import { useImperativeHandle, useLayoutEffect, useRef, type ComponentPropsWithRef } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

type Props = ComponentPropsWithRef<typeof Button>;

// Links, drag handles and controls with custom event contracts must retain
// their actual DOM attributes and handlers. Mobile Button forwards a subset.
const supportedProps = new Set([
  "block",
  "children",
  "className",
  "color",
  "danger",
  "disabled",
  "form",
  "htmlType",
  "icon",
  "iconPlacement",
  "id",
  "loading",
  "onClick",
  "onMouseDown",
  "onMouseUp",
  "onTouchStart",
  "onTouchEnd",
  "ref",
  "rootClassName",
  "shape",
  "size",
  "style",
  "tabIndex",
  "title",
  "type",
  "variant",
]);

export function ResponsiveButton(props: Props) {
  const mobile = useIsMobileLayout();
  if (
    !mobile ||
    !Object.entries(props).every(
      ([name, value]) =>
        value === undefined || supportedProps.has(name) || name.startsWith("aria-") || name.startsWith("data-"),
    )
  )
    return <Button {...props} />;
  return <TouchButton {...props} />;
}

function TouchButton({
  ref,
  children,
  className,
  rootClassName,
  icon,
  iconPlacement,
  danger,
  color,
  variant,
  htmlType,
  type,
  size,
  disabled,
  loading,
  id,
  title,
  shape,
  ...rest
}: Props) {
  const handle = useRef<ButtonRef>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  // The mobile ref wraps the native button and 5.43.0 omits id and title
  // from its rendered attributes even when supplied by a Form.Item.
  useImperativeHandle(ref, () => handle.current!.nativeElement!, []);
  useLayoutEffect(() => {
    const node = handle.current?.nativeElement;
    if (!node) return;
    if (id !== undefined) node.setAttribute("id", id);
    else node.removeAttribute("id");
    if (title !== undefined) node.setAttribute("title", title);
    else node.removeAttribute("title");
  }, [id, title]);

  const solid = variant === "solid" || type === "primary";
  const plain = type === "link" || type === "text" || variant === "link" || variant === "text" || variant === "filled";
  const tone: MobileButtonProps["color"] =
    danger || color === "danger" || color === "red"
      ? "danger"
      : color === "green"
        ? "success"
        : color === "orange" || color === "gold"
          ? "warning"
          : solid || type === "link" || variant === "link" || (color && color !== "default")
            ? "primary"
            : "default";
  const busy = Boolean(loading);
  const iconNode = icon && (
    <span className="mobile-command-icon" aria-hidden>
      {icon}
    </span>
  );
  return (
    <MobileButton
      {...rest}
      ref={handle}
      className={["mobile-command-button", className, rootClassName].filter(Boolean).join(" ")}
      type={htmlType}
      size={size === "large" || size === "small" ? size : "middle"}
      shape={shape === "round" || shape === "circle" ? "rounded" : "default"}
      color={tone}
      fill={plain ? "none" : solid || tone === "default" ? "solid" : "outline"}
      data-variant={variant ?? type}
      data-tone={color ?? tone}
      data-icon-button={Boolean(icon && children == null) || undefined}
      disabled={disabled ?? componentDisabled}
      loading={busy}
      loadingIcon={
        busy ? (
          <>
            {typeof loading === "object" && loading.icon !== undefined ? (
              loading.icon
            ) : (
              <DotLoading color="currentColor" aria-hidden />
            )}
            {children}
          </>
        ) : undefined
      }
      aria-busy={busy || rest["aria-busy"]}
    >
      {iconPlacement !== "end" && iconNode}
      {children}
      {iconPlacement === "end" && iconNode}
    </MobileButton>
  );
}
