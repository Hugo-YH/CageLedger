import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { ResponsiveSelector } from "./ResponsiveSelector";
import { ReadOnlyInput } from "./ReadOnlyInput";
import { PersonNamesInput } from "./PersonNamesInput";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("moves a single tab stop within a mobile selector without changing data until activation", () => {
  const onChange = vi.fn();
  const options = [
    { label: "甲", value: "a" },
    { label: "乙", value: "b", disabled: true },
    { label: "丙", value: "c" },
  ];
  render(
    <>
      <ResponsiveSelector aria-label="第一组" defaultValue={["a"]} multiple options={options} onChange={onChange} />
      <ResponsiveSelector aria-label="第二组" options={options} />
    </>,
  );
  const group = screen.getByRole("listbox", { name: "第一组" });
  const [a, b, c] = within(group).getAllByRole("option");
  expect(group).toHaveAttribute("aria-multiselectable", "true");
  expect(a).toHaveAttribute("tabindex", "0");
  expect(b).toHaveAttribute("aria-disabled", "true");
  a.focus();
  fireEvent.keyDown(a, { key: "ArrowRight" });
  expect(c).toHaveFocus();
  expect(a.tabIndex).toBe(-1);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(c, { key: " " });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0][0]).toEqual(["a", "c"]);
  expect(onChange.mock.calls[0][1].items).toEqual([options[0], options[2]]);
  fireEvent.keyDown(c, { key: "Home" });
  expect(a).toHaveFocus();
  fireEvent.keyDown(a, { key: "Enter" });
  expect(onChange.mock.calls[1][0]).toEqual(["c"]);
  expect(within(screen.getByRole("listbox", { name: "第二组" })).getAllByRole("option")[0].tabIndex).toBe(0);
});

it("respects the disabled prop and option field names on updates", () => {
  const onChange = vi.fn();
  const props = {
    options: [
      { title: "锁定", id: 0, locked: true },
      { title: "可用", id: 1 },
    ],
    fieldNames: { label: "title", value: "id", disabled: "locked" },
    onChange,
  };
  const view = render(<ResponsiveSelector {...props} />);
  const [locked, available] = screen.getAllByRole("option");
  expect(locked.tabIndex).toBe(-1);
  expect(available.tabIndex).toBe(0);
  view.rerender(<ResponsiveSelector {...props} disabled />);
  expect(available.tabIndex).toBe(-1);
  fireEvent.keyDown(available, { key: "Enter" });
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps native read-only semantics and raw names in mobile input fields", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const update = vi.fn();
  render(
    <>
      <ReadOnlyInput aria-label="自动匹配" title="可选中复制" value="10.00" />
      <PersonNamesInput aria-label="负责人" value="甲；乙" onChange={update} />
    </>,
  );
  const copyable = screen.getByRole("textbox", { name: "自动匹配" });
  expect(copyable.closest(".adm-input")).not.toBeNull();
  expect(copyable).toHaveAttribute("readonly");
  expect(copyable).toHaveAttribute("title", "可选中复制");
  expect(copyable).toHaveAttribute("data-ui", "read-only-input");
  copyable.focus();
  expect(copyable).toHaveFocus();
  const names = screen.getByRole("textbox", { name: "负责人" });
  expect(names.closest(".adm-input")).not.toBeNull();
  expect(names).toHaveValue("甲、乙");
  fireEvent.focus(names);
  expect(names).toHaveValue("甲；乙");
  fireEvent.change(names, { target: { value: "甲；乙；丙" } });
  expect(update).toHaveBeenCalledWith("甲；乙；丙");
});
