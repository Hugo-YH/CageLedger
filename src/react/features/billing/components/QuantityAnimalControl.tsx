import { BarChartOutlined, CloseOutlined } from "@ant-design/icons";
import { Flex, Popover, Tooltip, Typography } from "antd";
import { useEffect, useEffectEvent, useId, useRef } from "react";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { ResponsiveSwitch as Switch } from "../../../components/ui/ResponsiveSwitch";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";

export function QuantityAnimalControl({ editor }: { editor: QuantitySheetEditor }) {
  const { animalDetails, animalGuide, unit, setField } = editor;
  const required = unit === "animal_day";
  const open = Boolean(animalGuide);
  const mobile = useIsMobileLayout();
  const anchor = useRef<HTMLSpanElement>(null);
  const description = useId();
  const change = (checked: boolean) => setField("animalDetailEnabled", checked);

  function finish(enable: boolean) {
    if (enable) change(true);
    else animalGuide?.mute();
    anchor.current?.querySelector<HTMLElement>('[role="switch"]')?.focus({ preventScroll: true });
  }

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) finish(false);
  });
  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [open]);

  return (
    <Tooltip
      destroyOnHidden
      title={open ? null : required ? "当前房间按只/天计费，动物数量必须填写。" : "打开后记录动物数量变化。"}
    >
      <div className={`quantity-animal-control ${animalDetails ? "enabled" : ""} ${required ? "required locked" : ""}`}>
        <Popover
          open={open}
          trigger="click"
          placement={mobile ? "bottom" : "bottomLeft"}
          arrow={{ pointAtCenter: true }}
          destroyOnHidden
          onOpenChange={(visible) => {
            if (!visible) animalGuide?.hide();
          }}
          styles={{
            root: { width: mobile ? "min(384px, 100vw)" : 352 },
            container: { padding: "var(--space-4)", marginInline: mobile ? "var(--space-4)" : undefined },
          }}
          content={
            <Flex vertical gap={8} role="group" aria-label="动物数量录入指引">
              <Flex align="center" gap={8}>
                <BarChartOutlined aria-hidden style={{ color: "var(--primary)", fontSize: "var(--text-lg)" }} />
                <Typography.Text strong style={{ flex: 1, fontSize: "var(--text-lg)" }}>
                  建议开启「动物数量」
                </Typography.Text>
                <Tooltip title="本周不再提示">
                  <Button
                    type="text"
                    aria-label="关闭指引，本周不再提示"
                    icon={<CloseOutlined aria-hidden />}
                    onClick={() => finish(false)}
                  />
                </Tooltip>
              </Flex>
              <Typography.Text id={description} type="secondary">
                开启后，可以填写新增和减少动物只数，供饲养运行数据（饲养月报）统计分析，月初数据会自动继承上月底数据。
              </Typography.Text>
              <Flex align="center" justify="space-between" wrap gap={8}>
                <Button type="text" onClick={() => finish(false)}>
                  本周不再提示
                </Button>
                <Button type="primary" onClick={() => finish(true)}>
                  立即开启
                </Button>
              </Flex>
            </Flex>
          }
        >
          <span className="quantity-animal-switch" ref={anchor} data-guided={open || undefined}>
            <Switch
              aria-label="动物数量"
              aria-describedby={open ? description : undefined}
              checked={animalDetails}
              disabled={required}
              onChange={change}
            />
          </span>
        </Popover>
        <span>动物数量</span>
      </div>
    </Tooltip>
  );
}
