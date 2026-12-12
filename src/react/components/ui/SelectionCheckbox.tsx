import { Checkbox } from "antd";
import { Checkbox as MobileCheckbox } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

interface Props {
  "aria-label": string;
  checked: boolean;
  disabled?: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
}

export function SelectionCheckbox({ onChange, ...props }: Props) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Checkbox {...props} onChange={(e) => onChange(e.target.checked)} />;
  const label = props["aria-label"];
  return (
    <MobileCheckbox {...props} className="mobile-select-record" onChange={onChange}>
      <span className={label.startsWith("全选") ? undefined : "app-visually-hidden"}>{label}</span>
    </MobileCheckbox>
  );
}
