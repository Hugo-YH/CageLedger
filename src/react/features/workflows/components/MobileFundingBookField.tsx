import { DownOutlined } from "@ant-design/icons";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { MobileFieldPopup, MobileFieldTrigger } from "../../../components/ui/MobileFieldTrigger";
import { MobileSearchOptions } from "../../../components/ui/MobileSearchOptions";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useMobileFieldPopup } from "../../../hooks/useMobileFieldPopup";
import { useMobileViewport } from "../../../components/ui/mobileViewport";

type Props = {
  id?: string;
  value?: string;
  onChange?: (value: string) => void;
  options: { label: string; value: string }[];
  loading: boolean;
};

export function MobileFundingBookField({ id, value, onChange, options, loading }: Props) {
  const { visible, open, close, trigger, panelId } = useMobileFieldPopup();
  useMobileViewport(visible);
  return (
    <div data-ui="mobile-input-action">
      <MobileFieldTrigger
        id={id}
        ref={trigger}
        aria-label="经费本编号"
        aria-description={value || undefined}
        aria-expanded={visible}
        aria-controls={visible ? panelId : undefined}
        data-placeholder={value ? undefined : "true"}
        icon={<DownOutlined aria-hidden />}
        iconPlacement="end"
        onClick={open}
      >
        {value || "选择或输入经费本编号"}
      </MobileFieldTrigger>
      {value && (
        <Button
          aria-label="清除经费本编号"
          icon={<ActionIcon name="clear" />}
          onClick={() => {
            onChange?.("");
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {visible && (
        <MobileFieldPopup id={panelId} label="经费本编号">
          {(getContainer) => (
            <MobileSearchOptions
              title="经费本编号"
              options={options}
              selected={value}
              manualInput={{ placeholder: "搜索或输入经费本编号", confirmText: "填入编号", loading }}
              choose={(key) => onChange?.(String(key))}
              getContainer={getContainer}
              close={close}
            />
          )}
        </MobileFieldPopup>
      )}
    </div>
  );
}
