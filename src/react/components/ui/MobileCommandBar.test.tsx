import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { ActionIcon } from "./ActionIcon";
import { CommandBar } from "./CommandBar";
import { ListViewControls } from "./ListViewControls";
import { ResponsiveButton } from "./ResponsiveButton";
import { RowActions } from "./RowActions";

vi.mock("../../hooks/useIsMobileLayout", () => ({ useIsMobileLayout: () => true }));

afterEach(cleanup);

it("forwards the native submitter to an external form and blocks a second save while pending", () => {
  const ref = createRef<HTMLButtonElement>();
  const submit = vi.fn();
  const view = (saving: boolean, disabled = false) => (
    <ConfigProvider componentDisabled={disabled}>
      <form
        id="entry"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      />
      <ResponsiveButton
        id="save"
        title="保存编辑"
        form="entry"
        htmlType="submit"
        type="primary"
        ref={ref}
        icon={<ActionIcon name="save" />}
        loading={saving}
      >
        保存统计表
      </ResponsiveButton>
    </ConfigProvider>
  );
  const { rerender } = render(view(false));
  const button = screen.getByRole("button", { name: "保存统计表" });
  expect(button).toHaveClass("adm-button-primary");
  expect(button).toBe(ref.current);
  expect(button).toHaveAttribute("id", "save");
  expect(button).toHaveAttribute("title", "保存编辑");
  expect(button).toHaveAttribute("type", "submit");
  expect(button).toHaveAttribute("form", "entry");
  fireEvent.click(button);
  rerender(view(true));
  expect(screen.getByRole("button", { name: "保存统计表" })).toBe(button);
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  fireEvent.click(button);
  rerender(view(false, true));
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(submit).toHaveBeenCalledOnce();
});

it("preserves the link contract when downloading a file", () => {
  render(
    <ResponsiveButton href="/reports" download="报告.pdf">
      下载报告
    </ResponsiveButton>,
  );
  const link = screen.getByRole("link", { name: "下载报告" });
  expect(link).toHaveAttribute("href", "/reports");
  expect(link).toHaveAttribute("download", "报告.pdf");
});

it("retains the selected count and action label during batch downloads", () => {
  render(
    <ResponsiveButton loading icon={<ActionIcon name="download" />}>
      下载附件（{2} 项）
    </ResponsiveButton>,
  );
  expect(screen.getByRole("button", { name: "下载附件（2 项）" })).toBeDisabled();
});

it("keeps the page title and selection together and folds filters without losing input", () => {
  const onClear = vi.fn();
  render(
    <CommandBar
      title="已保存数量统计表"
      selection={{ count: 12, onClear, description: "当前筛选范围" }}
      filters={
        <div>
          <input aria-label="项目" />
          <input aria-label="负责人" />
        </div>
      }
    />,
  );
  const heading = screen.getByRole("heading", { name: "已保存数量统计表", level: 2 });
  expect(heading.closest(".adm-nav-bar")).toBeInTheDocument();
  const toolbar = screen.getByRole("group", { name: "工作区操作" });
  expect(toolbar).toContainElement(heading);
  expect(within(toolbar).getByText("已选 12 项")).toHaveClass("adm-tag");
  expect(toolbar).toHaveTextContent("当前筛选范围");
  fireEvent.click(within(toolbar).getByRole("button", { name: "清空选择" }));
  expect(onClear).toHaveBeenCalledOnce();
  const toggle = screen.getByRole("button", { name: "筛选条件" });
  const input = screen.getByRole("textbox", { name: "项目" });
  fireEvent.change(input, { target: { value: "A-12" } });
  fireEvent.click(toggle);
  expect(input).not.toBeVisible();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(input).toBeVisible();
  expect(input).toHaveValue("A-12");
});

it("removes an unavailable page menu but keeps a pending selection cancellable", async () => {
  const clear = vi.fn();
  const action = { key: "new", label: "新建", icon: <ActionIcon name="create" />, onClick: vi.fn() };
  const trigger = () => screen.queryByRole("button", { name: "本页操作" });
  const { rerender } = render(<CommandBar responsiveActions={[]} />);
  expect(trigger()).toBeNull();
  rerender(<CommandBar responsiveActions={[{ ...action, disabled: true }]} />);
  expect(trigger()).toBeNull();
  rerender(<CommandBar responsiveActions={[action]} />);
  fireEvent.click(trigger()!);
  expect(await screen.findByRole("menuitem", { name: "新建" })).toBeEnabled();
  rerender(<CommandBar responsiveActions={[{ ...action, loading: true }]} />);
  expect(trigger()).toBeNull();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(action.onClick).not.toHaveBeenCalled();

  rerender(<CommandBar responsiveActions={[]} selection={{ count: 0, pending: true, onClear: clear }} />);
  expect(trigger()).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger()!);
  fireEvent.click(await screen.findByRole("menuitem", { name: "清空选择" }));
  expect(clear).toHaveBeenCalledOnce();
});

it("supports keyboard activation, skips disabled items and hands focus back to the real trigger", async () => {
  const create = vi.fn();
  const clear = vi.fn();
  const refresh = vi.fn();
  render(
    <CommandBar
      title="统计表"
      ariaLabel="统计表操作"
      responsiveActions={[
        { key: "new", label: "新建", icon: <ActionIcon name="create" />, onClick: create },
        { key: "refresh", label: "刷新", icon: <ActionIcon name="refresh" />, loading: true, onClick: refresh },
      ]}
      selection={{ count: 0, onClear: clear }}
    />,
  );
  const trigger = screen.getByRole("button", { name: "本页操作" });
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "统计表操作" });
  expect(menu).toHaveClass("adm-action-sheet");
  const option = within(menu).getByRole("menuitem", { name: "新建" });
  expect(option).toHaveFocus();
  const pending = within(menu).getByRole("menuitem", { name: "刷新" });
  expect(pending).toHaveAttribute("aria-disabled", "true");
  expect(pending).toHaveAttribute("aria-busy", "true");
  fireEvent.click(pending);
  expect(refresh).not.toHaveBeenCalled();
  expect(within(menu).queryByRole("menuitem", { name: "清空选择" })).toBeNull();
  expect(clear).not.toHaveBeenCalled();
  fireEvent.keyDown(option, { key: "ArrowDown" });
  const cancel = within(menu).getByRole("menuitem", { name: "取消" });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: "Home" });
  expect(option).toHaveFocus();
  fireEvent.keyDown(option, { key: "Enter" });
  expect(create).toHaveBeenCalledExactlyOnceWith(trigger);
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("dismisses the row action sheet with Escape without executing a destructive action", async () => {
  const remove = vi.fn();
  render(
    <RowActions
      lowFrequencyActions={[
        { key: "remove", label: "删除", danger: true, icon: <ActionIcon name="remove" />, onClick: remove },
        { key: "edit", label: "编辑", icon: <ActionIcon name="edit" />, onClick: vi.fn() },
      ]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "行更多操作" });
  fireEvent.click(trigger);
  const item = await screen.findByRole("menuitem", { name: "删除" });
  fireEvent.keyDown(item, { key: "Escape" });
  expect(remove).not.toHaveBeenCalled();
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("keeps server values when clearing one translated chip without display preferences", () => {
  const onFiltersChange = vi.fn();
  render(
    <ListViewControls
      filters={{ month: ["2026-12"], status: ["editable"] }}
      valueLabels={{ status: { editable: "可编辑" } }}
      onFiltersChange={onFiltersChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "清除筛选 月份：2026-12" }));
  expect(onFiltersChange).toHaveBeenCalledWith({ status: ["editable"] });
  fireEvent.click(screen.getByRole("button", { name: "清除全部筛选" }));
  expect(onFiltersChange).toHaveBeenLastCalledWith({});
});
