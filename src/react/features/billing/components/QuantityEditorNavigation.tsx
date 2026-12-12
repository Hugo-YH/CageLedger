import { AppstoreOutlined, CalculatorOutlined, TableOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { Dropdown, Tag } from "antd";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ActionButton, CommandBar } from "../../../components/ui";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { QUANTITY_ROWS_PER_PAGE } from "../quantitySheetEditorModel";

function pageCount(rowCount: number) {
  return Math.max(1, Math.ceil(rowCount / QUANTITY_ROWS_PER_PAGE));
}

function goToSection(key: string) {
  const form = document.getElementById("quantity-sheet-entry-form");
  const target = form?.querySelector<HTMLElement>(
    key === "options" ? ".quantity-options-toggle" : `[data-quantity-section="${key}"]`,
  );
  if (!target) return;
  // Move the keyboard cursor with the viewport. Opening a calendar or a file dialog remains explicit.
  const field = target.querySelector<HTMLElement>('[data-quantity-field="date"]');
  (field ?? target).focus({ preventScroll: true });
  target.scrollIntoView({ block: "start", inline: "start", behavior: "instant" });
}

export function QuantitySectionMenu({ rowCount, disabled }: { rowCount: number; disabled: boolean }) {
  const pages = pageCount(rowCount);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeMenu(event: KeyboardEvent) {
    if (!open || event.key !== "Escape") return;
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      trigger={["click"]}
      disabled={disabled}
      styles={{ menu: { maxHeight: "min(480px, 60dvh)", overflowY: "auto" } }}
      menu={{
        items: [
          { key: "basic", label: "基础信息", icon: <AppstoreOutlined aria-hidden /> },
          { key: "project", label: "项目与伦理", icon: <ActionIcon name="document" /> },
          { key: "paper", label: "纸质数量统计表", icon: <ActionIcon name="upload" /> },
          { key: "options", label: "计费扩展选项", icon: <CalculatorOutlined aria-hidden /> },
          { type: "divider" },
          ...Array.from({ length: pages }, (_, index) => ({
            key: `page-${index + 1}`,
            label: pages === 1 ? "数量明细" : `数量明细 · 第 ${index + 1} 页`,
            icon: <TableOutlined aria-hidden />,
          })),
        ],
        onKeyDown: closeMenu,
        onClick: ({ key }) => goToSection(key),
      }}
    >
      <Button
        ref={trigger}
        icon={<UnorderedListOutlined aria-hidden />}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={closeMenu}
      >
        定位
      </Button>
    </Dropdown>
  );
}

export function QuantityDetailsToolbar({
  mobile,
  rowCount,
  openingNotice,
  onAdd,
}: {
  mobile: boolean;
  rowCount: number;
  openingNotice: ReactNode;
  onAdd: () => void;
}) {
  const pages = pageCount(rowCount);
  const requestedPage = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!mobile && pages === requestedPage.current) goToSection(`page-${pages}`);
    requestedPage.current = null;
  }, [pages, mobile]);
  const add = (
    <ActionButton
      icon={<ActionIcon name="create" />}
      className="info-button"
      onClick={() => {
        if (!mobile) requestedPage.current = pages + 1;
        onAdd();
      }}
    >
      新增统计表页
    </ActionButton>
  );
  if (mobile)
    return (
      <>
        <div className="quantity-page-toolbar compact">{add}</div>
        {openingNotice}
      </>
    );
  return (
    <CommandBar
      title="数量明细"
      titleSize="section"
      ariaLabel="数量明细操作"
      description="输入 5 即可填写当月 5 日，按 Alt + ↓ 打开日历。Tab 按日期顺序移到下一格，Shift + Tab 返回上一格。"
      context={
        <>
          <Tag>共 {pages} 页</Tag>
          {openingNotice}
        </>
      }
      actions={add}
    />
  );
}
