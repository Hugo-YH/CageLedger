import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as Antd from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantSettingsResponse } from "../../../contracts/assistantSettings";
import { ApiError } from "../../api/client";
import { AntdProvider } from "../../components/ui";
import { UiProvider } from "../../state/ui";
import { AssistantSettingsView } from "./AssistantSettingsView";

const api = vi.hoisted(() => ({
  query: {} as {
    data?: AssistantSettingsResponse;
    isError: boolean;
    isFetching: boolean;
    refetch: ReturnType<typeof vi.fn>;
  },
  save: { isPending: false, mutateAsync: vi.fn() },
}));
const feedback = vi.hoisted(() => ({ success: vi.fn(), message: { info: vi.fn() } }));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => feedback }));
vi.mock("../../hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("../../api/assistantSettings", () => ({
  useAssistantSettings: () => api.query,
  useSaveAssistantSettings: () => api.save,
}));
vi.mock("../../api/administration", () => ({
  useUsers: () => ({
    data: {
      users: [
        { id: "admin", role: "admin", active: true, displayName: "当前管理员", username: "admin" },
        { id: "other-admin", role: "admin", active: true, displayName: "另一管理员", username: "other-admin" },
        { id: "former-admin", role: "admin", active: false, displayName: "已停用管理员", username: "former-admin" },
        { id: "staff", role: "room_admin", active: true, displayName: "房间管理员", username: "staff" },
      ],
    },
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("antd", async (importOriginal) => ({
  ...(await importOriginal<typeof Antd>()),
  Select: ({
    id,
    value,
    options,
    disabled,
    onChange,
    "aria-label": label,
  }: {
    id: string;
    value: string[];
    options: Array<{ value: string; label: string }>;
    disabled: boolean;
    onChange: (selected: string[]) => void;
    "aria-label": string;
  }) => (
    <select
      id={id}
      aria-label={label}
      multiple
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Array.from(event.target.selectedOptions, (option) => option.value))}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const initial: AssistantSettingsResponse = {
  item: {
    enabled: true,
    accessMode: "all_admins",
    allowedUserIds: [],
    allowAllData: true,
    updatedAt: "2026-12-01T00:00:00Z",
  },
  canUse: true,
  model: { configured: true, name: "deepseek-chat" },
};

function view() {
  return (
    <UiProvider>
      <AntdProvider>
        <AssistantSettingsView />
      </AntdProvider>
    </UiProvider>
  );
}

beforeEach(() => {
  api.query = { data: initial, isError: false, isFetching: false, refetch: vi.fn().mockResolvedValue({}) };
  api.save.mutateAsync.mockReset();
  feedback.success.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, matches: false, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps settings accessible when use is denied and saves only selected active administrators", async () => {
  api.query.data = { ...initial, canUse: false };
  api.save.mutateAsync.mockResolvedValue({
    ...initial,
    canUse: false,
    item: { ...initial.item, accessMode: "selected_admins", allowedUserIds: ["other-admin"] },
  });
  render(view());
  expect(screen.getByText("当前账号未获授权")).toBeInTheDocument();
  expect(screen.getByText("模型已配置")).toBeInTheDocument();
  expect(screen.getByText("deepseek-chat")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "指定系统管理员" }));
  const saveButton = screen.getByRole("button", { name: "保存设置" });
  expect(saveButton).toBeDisabled();
  const admins = screen.getByLabelText("可使用助手的管理员");
  expect(screen.getByText("修改未保存")).toBeInTheDocument();
  expect(screen.getByText("已选 0 / 2 人")).toBeInTheDocument();
  expect(
    within(admins)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["当前管理员（admin）", "另一管理员（other-admin）"]);
  const allowed = within(admins).getByRole<HTMLOptionElement>("option", { name: "另一管理员（other-admin）" });
  allowed.selected = true;
  fireEvent.change(admins);
  expect(screen.getByText("已选 1 / 2 人")).toBeInTheDocument();
  fireEvent.click(saveButton);
  await waitFor(() =>
    expect(api.save.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      enabled: true,
      accessMode: "selected_admins",
      allowedUserIds: ["other-admin"],
      allowAllData: true,
      expectedUpdatedAt: initial.item.updatedAt,
    }),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled());
  expect(screen.queryByText("修改未保存")).not.toBeInTheDocument();
});

it("keeps an unsaved draft through conflicts and discards to the latest available settings", async () => {
  api.save.mutateAsync.mockRejectedValue(new ApiError("助手设置已更新，请刷新。", 409, {}));
  const rendered = render(view());
  const enabled = screen.getByRole("switch", { name: "启用 AI 助手" });
  fireEvent.click(enabled);
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("助手设置已更新");
  expect(enabled).toHaveAttribute("aria-checked", "false");
  expect(api.save.mutateAsync).toHaveBeenCalledTimes(1);

  api.query.data = {
    ...initial,
    item: {
      ...initial.item,
      accessMode: "selected_admins",
      allowedUserIds: ["admin"],
      updatedAt: "2026-12-01T00:10:00Z",
    },
  };
  rendered.rerender(view());
  expect(enabled).toHaveAttribute("aria-checked", "false");
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(screen.getByRole("switch", { name: "启用 AI 助手" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("radio", { name: "指定系统管理员" })).toBeChecked();
  expect(screen.getByLabelText("可使用助手的管理员")).toHaveValue(["admin"]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("drops stale accounts on save and allows all admins with an empty whitelist", async () => {
  api.query.data = {
    ...initial,
    item: { ...initial.item, accessMode: "selected_admins", allowedUserIds: ["former-admin", "admin"] },
  };
  api.save.mutateAsync.mockResolvedValue(initial);
  render(view());
  expect(screen.getByLabelText("可使用助手的管理员")).toHaveValue(["admin"]);
  expect(screen.getByText("不符合当前模式的账号会在保存时移除。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "所有系统管理员" }));
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() =>
    expect(api.save.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      enabled: true,
      accessMode: "all_admins",
      allowedUserIds: [],
      allowAllData: true,
      expectedUpdatedAt: initial.item.updatedAt,
    }),
  );
});

it("allows all users or a room administrator selected from the active accounts", async () => {
  api.save.mutateAsync.mockImplementation((values) =>
    Promise.resolve({ ...initial, item: { ...values, updatedAt: "2026-12-01T00:01:00Z" } }),
  );
  render(view());
  fireEvent.click(screen.getByRole("radio", { name: "指定用户" }));
  const accounts = screen.getByLabelText("可使用助手的用户");
  const staff = within(accounts).getByRole<HTMLOptionElement>("option", { name: "房间管理员（staff）" });
  expect(within(accounts).queryByRole("option", { name: /已停用管理员/ })).not.toBeInTheDocument();
  staff.selected = true;
  fireEvent.change(accounts);
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() =>
    expect(api.save.mutateAsync).toHaveBeenNthCalledWith(1, {
      enabled: true,
      accessMode: "selected_users",
      allowedUserIds: ["staff"],
      allowAllData: true,
      expectedUpdatedAt: initial.item.updatedAt,
    }),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled());
  fireEvent.click(screen.getByRole("radio", { name: "所有用户" }));
  const dataScope = screen.getByRole("switch", { name: "普通账号可查询全部业务数据" });
  expect(dataScope).toHaveAttribute("aria-checked", "true");
  fireEvent.click(dataScope);
  expect(dataScope).toHaveAttribute("aria-checked", "false");
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() =>
    expect(api.save.mutateAsync).toHaveBeenNthCalledWith(2, {
      enabled: true,
      accessMode: "all_users",
      allowedUserIds: [],
      allowAllData: false,
      expectedUpdatedAt: "2026-12-01T00:01:00Z",
    }),
  );
});
