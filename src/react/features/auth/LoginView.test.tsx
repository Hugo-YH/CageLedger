import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LoginView } from "./LoginView";

const login = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }));
const layout = vi.hoisted(() => ({ mobile: true }));
vi.mock("../../api/session", () => ({ useLogin: () => login }));
vi.mock("../../hooks/useIsMobileLayout", () => ({ useIsMobileLayout: () => layout.mobile }));

beforeEach(() => {
  layout.mobile = true;
  login.isPending = false;
  login.mutateAsync.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps credentials across layout changes, trims only the username, and guards concurrent sign-in", async () => {
  login.mutateAsync.mockReturnValue(new Promise<void>(() => {}));
  const view = render(<LoginView />);
  const username = screen.getByLabelText("用户名");
  const password = screen.getByLabelText("密码");
  expect(username.closest(".adm-form")).not.toBeNull();
  expect(password).toHaveAttribute("type", "password");
  fireEvent.change(username, { target: { value: "  demo  " } });
  fireEvent.change(password, { target: { value: " demo password " } });
  layout.mobile = false;
  view.rerender(<LoginView />);
  expect(screen.getByLabelText("用户名")).toHaveValue("  demo  ");
  expect(screen.getByLabelText("密码")).toHaveValue(" demo password ");
  layout.mobile = true;
  view.rerender(<LoginView />);
  const submit = screen.getByRole("button", { name: "登录" });
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(login.mutateAsync).toHaveBeenCalledOnce());
  expect(login.mutateAsync).toHaveBeenCalledWith({ username: "demo", password: " demo password " });
});

it("keeps login validation in the mobile form and focuses the first missing field", async () => {
  render(<LoginView />);
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  expect(await screen.findByText("请输入用户名")).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText("用户名")).toHaveFocus());
  expect(login.mutateAsync).not.toHaveBeenCalled();
});

it("rejects a blank desktop username, focuses the field and keeps the password intact", async () => {
  layout.mobile = false;
  render(<LoginView />);
  const username = screen.getByLabelText("用户名");
  const password = screen.getByLabelText("密码");
  expect(username).toHaveFocus();
  fireEvent.change(username, { target: { value: "   " } });
  fireEvent.change(password, { target: { value: "  with spaces " } });
  password.focus();
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await waitFor(() => expect(screen.getByText("请输入用户名")).toBeVisible());
  await waitFor(() => expect(username).toHaveFocus());
  expect(password).toHaveValue("  with spaces ");
  expect(login.mutateAsync).not.toHaveBeenCalled();
});

it("identifies a pending desktop login and keeps the credentials visible for recovery", () => {
  layout.mobile = false;
  const view = render(<LoginView />);
  fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "demo" } });
  login.isPending = true;
  view.rerender(<LoginView />);
  const submit = screen.getByRole("button", { name: "登录" });
  expect(submit).toHaveAttribute("aria-busy", "true");
  expect(submit).toHaveTextContent("正在登录");
  expect(screen.getByLabelText("用户名")).toHaveAttribute("readonly");
  expect(screen.getByLabelText("用户名")).toHaveValue("demo");
  expect(screen.getByLabelText("密码")).toHaveAttribute("type", "password");
  expect(screen.getByRole("link", { name: "项目主页" })).toHaveAttribute("href", "/");
  expect(screen.getByRole("link", { name: "使用文档" })).toHaveAttribute("href", "/docs/");
});
