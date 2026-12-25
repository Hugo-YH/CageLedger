import { EyeInvisibleOutlined, EyeOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "./ResponsiveButton";
import { ConfigProvider, Input } from "antd";
import type { InputProps, InputRef } from "antd";
import type { PasswordProps } from "antd/es/input/Password";
import type { TextAreaProps, TextAreaRef } from "antd/es/input/TextArea";
import { Input as MobileInput, TextArea as MobileTextArea } from "antd-mobile";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ChangeEventHandler, Ref } from "react";

import { useEditingLayout } from "./useEditingLayout";
import { mobileFieldProps, syncNativeField } from "./mobileFieldAttributes";

type TextElement = HTMLInputElement | HTMLTextAreaElement;

function syncField(native: TextElement | undefined | null, props: InputProps | TextAreaProps) {
  if (!native) return;
  syncNativeField(native, props);
  native.required = Boolean(props.required);
  if (props.title === undefined) native.removeAttribute("title");
  else native.title = props.title;
}

const mobileFieldStyle = { "--font-size": "var(--cl-input-font-size-mobile)", "--placeholder-color": "var(--muted)" };

function relayChange<T extends TextElement>(
  event: ChangeEvent<HTMLDivElement>,
  field: T | null | undefined,
  handler: ChangeEventHandler<T> | undefined,
) {
  if (!field || event.target !== field || !handler) return;
  // Preserve the event and give form handlers the same currentTarget as desktop Input.
  const fieldEvent = Object.create(event, { currentTarget: { value: field } }) as ChangeEvent<T>;
  handler(fieldEvent);
}

const supportedInputProps = new Set([
  "id",
  "name",
  "type",
  "value",
  "defaultValue",
  "placeholder",
  "disabled",
  "required",
  "readOnly",
  "title",
  "autoComplete",
  "autoFocus",
  "inputMode",
  "maxLength",
  "minLength",
  "max",
  "pattern",
  "onChange",
  "onBlur",
  "onFocus",
  "onPressEnter",
  "onKeyDown",
  "onKeyUp",
  "onCompositionStart",
  "onCompositionEnd",
  "onPaste",
  "className",
  "style",
  "status",
]);

function supportsMobile(props: object, supported: Set<string>) {
  return Object.entries(props).every(
    ([name, value]) =>
      value === undefined || supported.has(name) || name.startsWith("aria-") || name.startsWith("data-"),
  );
}

export function ResponsiveInput({ ref, ...props }: InputProps & { ref?: Ref<InputRef> }) {
  const { mobile, ...focus } = useEditingLayout(props.onFocus, props.onBlur);
  if (!mobile || props.type === "number" || !supportsMobile(props, supportedInputProps))
    return <Input {...props} {...focus} ref={ref} />;
  return <MobileTextField {...props} {...focus} ref={ref} />;
}

function MobileTextField({ ref, ...props }: InputProps & { ref?: Ref<InputRef> }) {
  const { onChange, onPressEnter, className, style, status, value, defaultValue, disabled, min, max, ...input } = props;
  const field = useRef<React.ComponentRef<typeof MobileInput>>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  useLayoutEffect(() => {
    syncField(field.current?.nativeElement, props);
  });
  useImperativeHandle(
    ref,
    () => ({
      get input() {
        return field.current?.nativeElement ?? null;
      },
      get nativeElement() {
        return field.current?.nativeElement ?? null;
      },
      focus: (options) => field.current?.nativeElement?.focus(options),
      blur: () => field.current?.blur(),
      select: () => field.current?.nativeElement?.select(),
      setSelectionRange: (start, end, direction) =>
        field.current?.nativeElement?.setSelectionRange(start, end, direction),
    }),
    [],
  );
  return (
    <div
      className={className}
      style={style}
      data-ui="mobile-field"
      data-status={status ?? (props["aria-invalid"] ? "error" : undefined)}
      data-disabled={(disabled ?? componentDisabled) ? "true" : undefined}
      onChange={(event) => relayChange(event, field.current?.nativeElement, onChange)}
    >
      <MobileInput
        {...mobileFieldProps(input)}
        style={mobileFieldStyle}
        ref={field}
        disabled={disabled ?? componentDisabled}
        min={typeof min === "number" ? min : undefined}
        max={typeof max === "number" ? max : undefined}
        value={value === undefined ? undefined : String(value ?? "")}
        defaultValue={defaultValue === undefined ? undefined : String(defaultValue)}
        onEnterPress={onPressEnter}
      />
    </div>
  );
}

const supportedTextAreaProps = new Set([...supportedInputProps, "rows", "autoSize", "showCount"]);

function ResponsiveTextArea({ ref, ...props }: TextAreaProps & { ref?: Ref<TextAreaRef> }) {
  const { mobile, ...focus } = useEditingLayout(props.onFocus, props.onBlur);
  if (
    !mobile ||
    props.onPaste ||
    typeof props.showCount === "object" ||
    !supportsMobile(props, supportedTextAreaProps)
  ) {
    return <Input.TextArea {...props} {...focus} ref={ref} />;
  }
  return <MobileTextAreaField {...props} {...focus} ref={ref} />;
}

function MobileTextAreaField({ ref, ...props }: TextAreaProps & { ref?: Ref<TextAreaRef> }) {
  const { onChange, onPressEnter, className, style, status, value, defaultValue, disabled, showCount, ...input } =
    props;
  const field = useRef<React.ComponentRef<typeof MobileTextArea>>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  useLayoutEffect(() => {
    const native = field.current?.nativeElement;
    syncField(native, props);
    if (native) {
      if (props.maxLength === undefined) native.removeAttribute("maxlength");
      else native.maxLength = props.maxLength;
    }
  });
  useImperativeHandle(
    ref,
    () => ({
      get nativeElement() {
        return field.current?.nativeElement ?? null;
      },
      focus: (options) => field.current?.nativeElement?.focus(options),
      blur: () => field.current?.blur(),
    }),
    [],
  );
  return (
    <div
      className={className}
      style={style}
      data-ui="mobile-field"
      data-kind="multiline"
      data-status={status ?? (props["aria-invalid"] ? "error" : undefined)}
      data-disabled={(disabled ?? componentDisabled) ? "true" : undefined}
      onChange={(event) => relayChange(event, field.current?.nativeElement, onChange)}
    >
      <MobileTextArea
        {...mobileFieldProps(input)}
        style={mobileFieldStyle}
        ref={field}
        disabled={disabled ?? componentDisabled}
        value={value === undefined ? undefined : String(value ?? "")}
        defaultValue={defaultValue === undefined ? undefined : String(defaultValue)}
        showCount={showCount === true}
        onEnterPress={onPressEnter}
      />
    </div>
  );
}

function ResponsivePassword({ ref, ...props }: PasswordProps & { ref?: Ref<InputRef> }) {
  const { mobile, ...focus } = useEditingLayout(props.onFocus, props.onBlur);
  const [visible, setVisible] = useState(false);
  const { componentDisabled } = ConfigProvider.useConfig();
  if (!mobile || !supportsMobile(props, supportedInputProps)) return <Input.Password {...props} {...focus} ref={ref} />;
  return (
    <div data-ui="mobile-input-action">
      <MobileTextField {...props} {...focus} type={visible ? "text" : "password"} ref={ref} />
      <Button
        variant="text"
        color="default"
        aria-label={visible ? "隐藏密码" : "显示密码"}
        aria-pressed={visible}
        disabled={props.disabled ?? componentDisabled}
        icon={visible ? <EyeInvisibleOutlined aria-hidden /> : <EyeOutlined aria-hidden />}
        onClick={() => setVisible((shown) => !shown)}
      />
    </div>
  );
}

ResponsiveInput.TextArea = ResponsiveTextArea;
ResponsiveInput.Password = ResponsivePassword;
