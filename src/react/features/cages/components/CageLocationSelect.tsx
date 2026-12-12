import { DownOutlined } from "@ant-design/icons";
import { Button, CheckList, Popup, SafeArea } from "antd-mobile";
import { ResponsiveSelect } from "../../../components/ui/ResponsiveSelect";
import { MobileFieldPopup, MobileFieldTrigger } from "../../../components/ui/MobileFieldTrigger";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useMobileFieldPopup } from "../../../hooks/useMobileFieldPopup";

interface LocationProps {
  id: string;
  className: string;
  "aria-label": string;
  options: { label: string; value: string }[];
  value: string;
  onChange: (value: string) => void;
}

const popupClasses = { popup: { root: "cage-room-filter-popup" } };

export function CageLocationSelect(props: LocationProps) {
  const mobile = useIsMobileLayout();
  if (!mobile)
    return (
      <ResponsiveSelect
        {...props}
        classNames={popupClasses}
        showSearch={props.id === "cages-room-select" ? { optionFilterProp: "label" } : undefined}
        placement={props.id === "cages-room-select" ? "bottomRight" : undefined}
      />
    );
  return <LocationPicker {...props} />;
}

/** Room names can wrap across lines. A scrollable list shows them in full. */
function LocationPicker({ "aria-label": label, id, className, value, options, onChange }: LocationProps) {
  const { trigger, visible, open, close, panelId } = useMobileFieldPopup();
  const current = options.find((option) => option.value === value)?.label;
  return (
    <>
      <MobileFieldTrigger
        ref={trigger}
        id={id}
        className={className}
        aria-label={label}
        aria-description={current}
        title={current}
        aria-expanded={visible}
        aria-controls={visible ? panelId : undefined}
        onClick={open}
        icon={<DownOutlined aria-hidden />}
        iconPlacement="end"
      >
        {current}
      </MobileFieldTrigger>
      {visible && (
        <MobileFieldPopup label={label} id={panelId}>
          {(getContainer) => (
            <Popup
              visible
              getContainer={getContainer}
              onClose={close}
              closeOnMaskClick
              bodyClassName="cage-location-popup"
            >
              <div className="cage-location-title">
                <strong>{label}</strong>
                <Button fill="none" color="primary" onClick={close}>
                  取消
                </Button>
              </div>
              <CheckList value={[value]} readOnly>
                {options.map((option) => (
                  <CheckList.Item key={option.value} value={option.value}>
                    <Button
                      fill="none"
                      block
                      aria-pressed={value === option.value}
                      onClick={() => {
                        if (value !== option.value) onChange(option.value);
                        close();
                      }}
                    >
                      {option.label}
                    </Button>
                  </CheckList.Item>
                ))}
              </CheckList>
              <SafeArea position="bottom" />
            </Popup>
          )}
        </MobileFieldPopup>
      )}
    </>
  );
}
