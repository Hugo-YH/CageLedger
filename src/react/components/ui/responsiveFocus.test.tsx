import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ResponsiveInput as Input } from "./ResponsiveInput";
import { ActionButton } from "./ActionButton";

function viewport(mobile: boolean) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  const media = Object.assign(new EventTarget(), { matches: mobile });
  vi.stubGlobal("matchMedia", () => media);
  return (next: boolean) => {
    act(() => {
      media.matches = next;
      media.dispatchEvent(new Event("change"));
    });
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([false, true])("keeps the active input and selection until blur (starts mobile: %s)", (mobile) => {
  const resize = viewport(mobile);
  const focus = vi.fn();
  const blur = vi.fn();
  render(
    <>
      <Input aria-label="名称" value="草稿内容" onFocus={focus} onBlur={blur} onChange={vi.fn()} />
      <Input.TextArea aria-label="说明" value="多行草稿" onChange={vi.fn()} />
      <Input.Password aria-label="登录密码" value="example" onChange={vi.fn()} />
    </>,
  );
  const name = () => screen.getByRole<HTMLInputElement>("textbox", { name: "名称" });
  const notes = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "说明" });
  const original = name();
  const isMobile = (node: HTMLElement) => !!node.closest('[data-ui="mobile-field"]');
  expect(isMobile(original)).toBe(mobile);
  act(() => original.focus());
  original.setSelectionRange(1, 3);
  resize(!mobile);
  expect(name()).toBe(original);
  expect(original).toHaveFocus();
  expect([original.selectionStart, original.selectionEnd]).toEqual([1, 3]);
  expect(isMobile(notes())).toBe(!mobile);
  const textarea = notes();
  act(() => textarea.focus());
  expect(focus).toHaveBeenCalledTimes(1);
  expect(blur).toHaveBeenCalledTimes(1);
  expect(isMobile(name())).toBe(!mobile);
  expect(name()).toHaveValue("草稿内容");
  resize(mobile);
  expect(notes()).toBe(textarea);
  expect(textarea).toHaveFocus();
  act(() => textarea.blur());
  expect(isMobile(notes())).toBe(mobile);
  expect(notes()).toHaveValue("多行草稿");

  const password = () => screen.getByLabelText<HTMLInputElement>("登录密码");
  const masked = password();
  act(() => masked.focus());
  masked.setSelectionRange(2, 4);
  resize(!mobile);
  expect(password()).toBe(masked);
  expect(masked).toHaveFocus();
  expect(masked).toHaveAttribute("type", "password");
  expect([masked.selectionStart, masked.selectionEnd]).toEqual([2, 4]);
  act(() => masked.blur());
  expect(isMobile(password())).toBe(!mobile);
  expect(password()).toHaveAttribute("type", "password");
  expect(password()).toHaveValue("example");
});

it("restores only the focused action when switching button renderers", () => {
  const resize = viewport(false);
  render(
    <>
      <ActionButton>返回本次录入</ActionButton>
      <ActionButton>编辑已保存的预约</ActionButton>
    </>,
  );
  const edit = () => screen.getByRole("button", { name: "编辑已保存的预约" });
  act(() => edit().focus());
  resize(true);
  expect(edit()).toHaveFocus();
  expect(edit()).toHaveClass("adm-button");
  resize(false);
  expect(edit()).toHaveFocus();
  expect(edit()).toHaveClass("ant-btn");
  act(() => edit().blur());
  resize(true);
  expect(document.body).toHaveFocus();
});
