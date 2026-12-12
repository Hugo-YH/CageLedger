import { CalendarOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "./ResponsiveButton";
import { ConfigProvider, DatePicker } from "antd";
import { CalendarPicker as MobileCalendar, DatePicker as MobileDatePicker } from "antd-mobile";
import dayjs from "dayjs";
import { useMemo } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMobileFieldPopup } from "../../hooks/useMobileFieldPopup";
import { ActionIcon } from "./ActionIcon";
import { MobileFieldPopup, MobileFieldTrigger } from "./MobileFieldTrigger";

interface DateInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  id?: string;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  picker?: "date" | "month";
  status?: "error" | "warning";
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

/** Keep API date strings at the boundary while sharing Ant's calendar and locale. */
export function DateInput(props: DateInputProps) {
  const mobile = useIsMobileLayout();
  return mobile ? <MobileDateField {...props} /> : <DesktopDateField {...props} />;
}

function DesktopDateField({
  label,
  value,
  onChange,
  id,
  min,
  max,
  required,
  disabled,
  picker = "date",
  status,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: DateInputProps) {
  const format = picker === "month" ? "YYYY-MM" : "YYYY-MM-DD";
  // A new Dayjs reference resets rc-picker's in-progress calendar value.
  // Feedback renders must not replace text that has not been submitted yet.
  const dateValue = useMemo(() => (value ? dayjs(value) : null), [value]);
  const minDateValue = useMemo(() => (min ? dayjs(min) : undefined), [min]);
  const maxDateValue = useMemo(() => (max ? dayjs(max) : undefined), [max]);
  return (
    <DatePicker
      id={id}
      aria-label={label}
      aria-required={required || undefined}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      status={status}
      disabled={disabled}
      allowClear={!required}
      picker={picker}
      format={format}
      value={dateValue}
      minDate={minDateValue}
      maxDate={maxDateValue}
      style={{ width: "100%" }}
      onChange={(date) => onChange(date?.format(format) || "")}
    />
  );
}

function MobileDateField({
  label,
  value,
  onChange,
  id,
  min,
  max,
  required,
  disabled,
  picker = "date",
  status,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: DateInputProps) {
  const { componentDisabled } = ConfigProvider.useConfig();
  const { visible, open, close, trigger, panelId } = useMobileFieldPopup();
  const isDisabled = disabled ?? componentDisabled;
  const format = picker === "month" ? "YYYY-MM" : "YYYY-MM-DD";
  const selected = useMemo(() => (value ? dayjs(value).toDate() : null), [value]);
  const minDate = useMemo(() => (min ? dayjs(min).toDate() : undefined), [min]);
  const maxDate = useMemo(() => (max ? dayjs(max).toDate() : undefined), [max]);
  const monthBounds = useMemo(() => {
    const now = dayjs();
    const month = dayjs(selected);
    return {
      min:
        minDate ?? (selected && month.isBefore(now.subtract(10, "year")) ? month.startOf("year").toDate() : undefined),
      max: maxDate ?? (selected && month.isAfter(now.add(10, "year")) ? month.endOf("year").toDate() : undefined),
    };
  }, [selected, minDate, maxDate]);
  const choose = (date: Date | null) => {
    if (date || !required) onChange(date ? dayjs(date).format(format) : "");
  };

  return (
    <div data-ui="mobile-input-action">
      <MobileFieldTrigger
        id={id}
        ref={trigger}
        disabled={isDisabled}
        aria-label={label}
        aria-description={[value, required ? "必填" : ""].filter(Boolean).join(" · ") || undefined}
        aria-expanded={visible}
        aria-controls={visible ? panelId : undefined}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        data-status={status}
        data-placeholder={value ? undefined : "true"}
        icon={<CalendarOutlined aria-hidden />}
        iconPlacement="end"
        onClick={open}
      >
        {value || (picker === "month" ? "请选择月份" : "请选择日期")}
      </MobileFieldTrigger>
      {value && !required ? (
        <Button
          aria-label={`清除${label}`}
          disabled={isDisabled}
          icon={<ActionIcon name="clear" />}
          onClick={() => {
            onChange("");
            trigger.current?.focus();
          }}
        />
      ) : null}
      {visible ? (
        <MobileFieldPopup id={panelId} label={label}>
          {(getContainer) =>
            picker === "date" ? (
              <MobileCalendar
                visible
                title={label}
                selectionMode="single"
                defaultValue={selected}
                min={minDate}
                max={maxDate}
                allowClear={!required}
                closeOnMaskClick
                getContainer={getContainer}
                popupBodyStyle={{ minHeight: 0, maxHeight: "90dvh" }}
                renderDate={(date) => {
                  const inactive = (minDate && date < minDate) || (maxDate && date > maxDate);
                  return (
                    <span role="button" aria-disabled={inactive || undefined} aria-label={dayjs(date).format(format)}>
                      {date.getDate()}
                    </span>
                  );
                }}
                onConfirm={choose}
                onClose={close}
              />
            ) : (
              <MobileDatePicker
                visible
                title={label}
                precision="month"
                value={selected}
                min={monthBounds.min}
                max={monthBounds.max}
                mouseWheel
                renderLabel={(part, number) => `${number} ${part === "year" ? "年" : "月"}`}
                getContainer={getContainer}
                onConfirm={choose}
                onClose={close}
              />
            )
          }
        </MobileFieldPopup>
      ) : null}
    </div>
  );
}
