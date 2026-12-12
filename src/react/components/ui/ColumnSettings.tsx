import { SettingOutlined, UndoOutlined } from "@ant-design/icons";
import { Button, Checkbox, Flex, Popover, Typography } from "antd";
import { useRef, useState } from "react";
import type { ListPresentation } from "./useListPresentation";

export function ColumnSettings({ view }: { view: ListPresentation }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      afterOpenChange={(shown) => {
        if (shown && document.activeElement === trigger.current)
          panel.current?.querySelector<HTMLElement>("input:enabled,button:enabled")?.focus({ preventScroll: true });
      }}
      placement="bottomRight"
      title="显示可选列"
      content={
        <Flex
          ref={panel}
          vertical
          gap={8}
          role="group"
          aria-label="可选列"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          {Object.entries(view.labels).map(([id, label]) => (
            <Checkbox
              key={id}
              checked={!view.hidden.includes(id)}
              disabled={view.mandatory(id)}
              onChange={(e) => view.show(id, e.target.checked)}
            >
              {label}
              {view.mandatory(id) ? "（筛选或排序中）" : ""}
            </Checkbox>
          ))}
          <Typography.Text type="secondary">仅调整当前账号在本机的显示</Typography.Text>
          <Button icon={<UndoOutlined aria-hidden />} onClick={view.restore}>
            恢复默认列和密度
          </Button>
        </Flex>
      }
    >
      <Button
        onKeyDown={(e) => {
          if (open && e.key === "Escape") {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        ref={trigger}
        icon={<SettingOutlined aria-hidden />}
        aria-expanded={open}
      >
        列设置{view.hidden.length ? " · " + view.hidden.length : ""}
      </Button>
    </Popover>
  );
}
