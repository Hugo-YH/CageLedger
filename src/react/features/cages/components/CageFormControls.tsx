import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import { PersonNamesInput } from "../../../components/ui/PersonNamesInput";
import { InputNumber } from "antd";
import type { Occupancy } from "../../../api/contracts";
import { DateInput } from "../../../components/ui";

export function Field({
  label,
  value,
  onChange,
  type = "text",
  max,
  personNames = false,
  disabled = false,
}: {
  personNames?: boolean;
  disabled?: boolean;
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  type?: string;
  max?: string;
}) {
  if (type === "number") {
    return (
      <label>
        {label}
        <InputNumber
          disabled={disabled}
          aria-label={label}
          min={0}
          style={{ width: "100%" }}
          value={value === "" ? null : Number(value)}
          onChange={(next) => onChange(next == null ? "" : String(next))}
        />
      </label>
    );
  }
  return (
    <label>
      {label}
      {type === "date" ? (
        <DateInput disabled={disabled} label={label} value={String(value)} onChange={onChange} max={max} />
      ) : personNames ? (
        <PersonNamesInput disabled={disabled} aria-label={label} value={String(value)} onChange={onChange} />
      ) : (
        <Input
          disabled={disabled}
          aria-label={label}
          max={max}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

const SLOT_STATUS_OPTIONS = [
  { value: "active", label: "在用" },
  { value: "reserved", label: "已预约" },
] satisfies { value: Occupancy["status"]; label: string }[];

export function SlotStatusSelect({
  disabled = false,
  id,
  value,
  onChange,
}: {
  id: string;
  value: Occupancy["status"];
  onChange: (value: Occupancy["status"]) => void;
  disabled?: boolean;
}) {
  return (
    <label htmlFor={id}>
      状态
      <Select<Occupancy["status"]>
        disabled={disabled}
        aria-label="状态"
        id={id}
        options={SLOT_STATUS_OPTIONS}
        style={{ width: "100%" }}
        value={value}
        onChange={onChange}
      />
    </label>
  );
}

export function SexSelect({
  id,
  value,
  onChange,
  disabled = false,
  preserveExisting = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  preserveExisting?: boolean;
}) {
  return (
    <label htmlFor={id}>
      性别
      <Select
        aria-label="性别"
        disabled={disabled}
        id={id}
        options={[
          ...(preserveExisting ? [{ value: "", label: "保留各笼性别" }] : []),
          { value: "unknown", label: preserveExisting ? "未填写" : "请选择" },
          { value: "male", label: "雄" },
          { value: "female", label: "雌" },
          { value: "mixed", label: "雌性/雄性" },
        ]}
        style={{ width: "100%" }}
        value={value}
        onChange={onChange}
      />
    </label>
  );
}
