import { MobileSearchOptions } from "./MobileSearchOptions";
import { DownOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "./ResponsiveButton";
import { ConfigProvider, Select } from "antd";
import type { SelectProps } from "antd";
import type { BaseOptionType, DefaultOptionType } from "antd/es/select";
import { Picker } from "antd-mobile";
import type { PickerColumnItem } from "antd-mobile/es/components/picker";
import { type ReactNode, useMemo } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMobileFieldPopup } from "../../hooks/useMobileFieldPopup";
import { ActionIcon } from "./ActionIcon";
import { MobileFieldPopup, MobileFieldTrigger } from "./MobileFieldTrigger";

const mobileProps = new Set([
  "allowClear",
  "className",
  "disabled",
  "id",
  "loading",
  "onChange",
  "options",
  "placeholder",
  "status",
  "style",
  "value",
]);

export function ResponsiveSelect<Value = unknown, Option extends BaseOptionType = DefaultOptionType>(
  props: SelectProps<Value, Option>,
) {
  const mobile = useIsMobileLayout();
  const options = props.options ?? [];
  const search = props.showSearch;
  const localSearch =
    typeof search === "object" &&
    search.optionFilterProp === "label" &&
    Object.keys(search).length === 1 &&
    options.every((option) => typeof option.label === "string");
  const simple =
    options.every(
      (option) =>
        !option.disabled && !option.options && (typeof option.value === "string" || typeof option.value === "number"),
    ) &&
    Object.entries(props).every(
      ([name, value]) =>
        value === undefined ||
        (name === "showSearch" && localSearch) ||
        mobileProps.has(name) ||
        name.startsWith("aria-") ||
        name.startsWith("data-"),
    );
  if (!mobile || !simple) return <Select {...props} />;
  return <MobileSelect {...props} />;
}

function MobileSelect<Value, Option extends BaseOptionType>({
  allowClear,
  showSearch,
  className,
  disabled,
  id,
  loading,
  onChange,
  options,
  placeholder,
  status,
  style,
  value,
  "aria-label": label,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  "aria-required": required,
}: SelectProps<Value, Option>) {
  const { componentDisabled } = ConfigProvider.useConfig();
  const { visible, open, close, trigger, panelId } = useMobileFieldPopup();
  const columns = useMemo<PickerColumnItem[][]>(
    () => [
      (options ?? []).map((option) => {
        const value = option.value as string | number;
        return { label: (option.label as ReactNode) ?? value, value };
      }),
    ],
    [options],
  );
  const current = options?.find((option) => option.value === value);
  const hasValue = typeof value === "string" || typeof value === "number";
  const displayed = (current?.label as ReactNode) ?? (hasValue ? value : (placeholder ?? "请选择"));
  const description = [label && typeof displayed === "string" ? displayed : "", required ? "必填" : ""]
    .filter(Boolean)
    .join(" · ");
  const inactive = disabled ?? componentDisabled;
  return (
    <div data-ui="mobile-input-action" className={className} style={style}>
      <MobileFieldTrigger
        id={id}
        ref={trigger}
        disabled={inactive || !columns[0].length}
        loading={loading}
        aria-label={label}
        aria-description={description || undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        aria-expanded={visible}
        aria-controls={visible ? panelId : undefined}
        data-status={status ?? (invalid ? "error" : undefined)}
        data-placeholder={hasValue ? undefined : "true"}
        icon={<DownOutlined aria-hidden />}
        iconPlacement="end"
        onClick={open}
      >
        {displayed}
      </MobileFieldTrigger>
      {allowClear && hasValue ? (
        <Button
          aria-label={label ? `清除${label}` : "清除所选项"}
          disabled={inactive}
          icon={<ActionIcon name="clear" />}
          onClick={() => {
            onChange?.(undefined as Value, undefined);
            trigger.current?.focus();
          }}
        />
      ) : null}
      {visible ? (
        <MobileFieldPopup id={panelId} label={label || (typeof placeholder === "string" ? placeholder : "选择选项")}>
          {(getContainer) =>
            showSearch ? (
              <MobileSearchOptions
                title={label ?? (typeof placeholder === "string" ? placeholder : "选择选项")}
                getContainer={getContainer}
                close={close}
                selected={current?.value as string | number | undefined}
                options={(options ?? []).map((item) => ({
                  label: String(item.label),
                  value: item.value as string | number,
                }))}
                choose={(key) => {
                  const option = options?.find((item) => item.value === key);
                  if (option && key !== value) onChange?.(key as Value, option);
                }}
              />
            ) : (
              <Picker
                visible
                title={label ?? placeholder}
                columns={columns}
                value={current ? [current.value] : undefined}
                mouseWheel
                getContainer={getContainer}
                onClose={close}
                onConfirm={([key]) => {
                  const option = options?.find((candidate) => candidate.value === key);
                  if (option && key !== value) onChange?.(key as Value, option);
                }}
              />
            )
          }
        </MobileFieldPopup>
      ) : null}
    </div>
  );
}
