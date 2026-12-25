import { ConfigProvider, InputNumber } from "antd";
import { Stepper, type StepperRef } from "antd-mobile";
import { useLayoutEffect, useRef } from "react";
import { useEditingLayout } from "../../components/ui/useEditingLayout";
import { syncNativeField } from "../../components/ui/mobileFieldAttributes";

export function ServiceQuantity({
  index,
  error,
  hours,
  value,
  onChange,
}: {
  index: number;
  error?: string;
  hours: boolean;
  value: number;
  onChange: (value: number) => void;
}) {
  const { mobile, ...focus } = useEditingLayout();
  const ref = useRef<StepperRef>(null);
  const { componentDisabled } = ConfigProvider.useConfig();
  const label = `计费数量 ${index + 1}`;
  const described = error ? `service-quantity-${index}-error` : undefined;
  useLayoutEffect(() => {
    const input = ref.current?.nativeElement;
    if (!mobile || !input) return;
    syncNativeField(input, { "aria-label": label, "aria-invalid": Boolean(error), "aria-describedby": described });
  }, [mobile, label, error, described]);
  const limits = { step: hours ? 0.5 : 1, min: 0, max: 1_000_000, value };
  return mobile ? (
    <Stepper
      {...limits}
      {...focus}
      ref={ref}
      disabled={componentDisabled}
      onChange={onChange}
      style={{ "--height": "44px", "--button-width": "44px", "--input-font-size": "16px" }}
    />
  ) : (
    <InputNumber
      {...limits}
      {...focus}
      aria-label={label}
      status={error ? "error" : undefined}
      aria-invalid={Boolean(error)}
      aria-describedby={described}
      onChange={(n) => onChange(Number(n ?? 0))}
    />
  );
}
