import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Profiler, type ChangeEvent, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CageRoom, ManagedUser } from "../../../api/contracts";
import { UserCreateForm, UserList, UserSaveProvider } from "./UserManagementPanels";
import { useUserSaveAction } from "./UserSaveContext";

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));

const api = vi.hoisted(() => ({ mutateAsync: vi.fn() }));

vi.mock("../../../api/administration", () => ({ useSaveUser: () => api }));
vi.mock("../../../components/ui", () => ({
  CommandBar: ({ title, actions }: { title: string; actions: ReactNode }) => (
    <>
      <h2>{title}</h2>
      {actions}
    </>
  ),
}));
vi.mock("antd", () => {
  const Input = ({
    value,
    onChange,
    ...props
  }: {
    value?: string;
    onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
    type?: string;
    "aria-label"?: string;
  }) =>
    props.type === "search" ? (
      <input type="search" aria-label={props["aria-label"]} value={value} onChange={onChange} />
    ) : (
      <input {...props} value={value} onChange={onChange} />
    );
  Input.Password = Input;
  return {
    Alert: ({ title, action }: { title: ReactNode; action?: ReactNode }) => (
      <div role="alert">
        {title}
        {action}
      </div>
    ),
    Button: ({
      children,
      disabled,
      loading,
      onClick,
      ...props
    }: {
      children: ReactNode;
      disabled?: boolean;
      loading?: boolean;
      onClick?: () => void;
    }) => (
      <button {...props} type="button" disabled={disabled} data-loading={loading ? "true" : "false"} onClick={onClick}>
        {children}
      </button>
    ),
    Card: ({ children }: { children: ReactNode }) => <section>{children}</section>,
    Checkbox: Object.assign(({ children }: { children?: ReactNode }) => <label>{children}</label>, {
      Group: () => null,
    }),
    Collapse: ({ items }: { items: Array<{ key: string; children: ReactNode }> }) => (
      <div>
        {items.map((item) => (
          <section aria-label={`账号 ${item.key}`} key={item.key}>
            {item.children}
          </section>
        ))}
      </div>
    ),
    ConfigProvider: { useConfig: () => ({ componentDisabled: false }) },
    Form: Object.assign(({ children }: { children: ReactNode }) => <div>{children}</div>, {
      Item: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    }),
    Input,
    Select: () => <select />,
    Space: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Tag: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    Transfer: () => null,
    Typography: { Text: ({ children }: { children: ReactNode }) => <span>{children}</span> },
  };
});

const rooms: CageRoom[] = [{ id: "room-1", name: "8014" }];
const users: ManagedUser[] = [
  {
    id: "alpha",
    username: "alpha",
    displayName: "甲",
    phone: "100",
    role: "room_admin",
    roomIds: ["room-1"],
    billingLockAllowed: false,
    active: true,
    updatedAt: "version-alpha",
  },
  {
    id: "beta",
    username: "beta",
    displayName: "乙",
    phone: "200",
    role: "room_admin",
    roomIds: ["room-1"],
    billingLockAllowed: false,
    active: true,
    updatedAt: "version-beta",
  },
];

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function view() {
  return (
    <UserSaveProvider>
      <UserList currentUserId="none" items={users} rooms={rooms} onDelete={vi.fn()} />
      <UserCreateForm rooms={rooms} />
    </UserSaveProvider>
  );
}

describe("user management save boundaries", () => {
  beforeEach(() => api.mutateAsync.mockReset());
  afterEach(cleanup);

  it("preserves an open account draft while narrowing the list by name or phone", () => {
    render(view());
    const beta = screen.getByLabelText("账号 beta");
    fireEvent.change(within(beta).getByDisplayValue("200"), { target: { value: "beta-draft" } });
    const search = screen.getByLabelText("检索工作人员");
    fireEvent.change(search, { target: { value: "100" } });
    expect(beta).not.toBeVisible();
    fireEvent.change(search, { target: { value: "乙" } });
    expect(within(beta).getByDisplayValue("beta-draft")).toBeVisible();
    expect(screen.getByLabelText("账号 alpha")).not.toBeVisible();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByLabelText("账号 alpha")).toBeVisible();
    expect(api.mutateAsync).not.toHaveBeenCalled();
  });

  it("coalesces a double save, retains another account draft, and preserves expectedUpdatedAt", async () => {
    const pending = deferred();
    api.mutateAsync.mockReturnValue(pending.promise);
    render(view());
    const alpha = screen.getByLabelText("账号 alpha");
    const beta = screen.getByLabelText("账号 beta");
    fireEvent.change(within(beta).getByDisplayValue("200"), { target: { value: "beta-draft" } });

    const alphaSave = within(alpha).getByRole("button", { name: "保存账号" });
    fireEvent.click(alphaSave);
    fireEvent.click(alphaSave);
    await waitFor(() => expect(api.mutateAsync).toHaveBeenCalledOnce());
    expect(api.mutateAsync).toHaveBeenCalledWith({
      id: "alpha",
      user: {
        username: "alpha",
        displayName: "甲",
        phone: "100",
        password: "",
        role: "room_admin",
        roomIds: ["room-1"],
        billingLockAllowed: false,
      },
      expectedUpdatedAt: "version-alpha",
    });
    expect(alphaSave).toHaveAttribute("data-loading", "true");
    expect(within(beta).getByRole("button", { name: "保存账号" })).toBeDisabled();
    expect(within(beta).getByDisplayValue("beta-draft")).toBeInTheDocument();

    await act(async () => {
      pending.resolve({ user: users[0] });
      await pending.promise;
    });
  });

  it("keeps the edited account draft after a failed save", async () => {
    api.mutateAsync.mockRejectedValueOnce(new Error("账号已被其他管理员更新"));
    render(view());
    const alpha = screen.getByLabelText("账号 alpha");
    const phone = within(alpha).getByDisplayValue("100");
    fireEvent.change(phone, { target: { value: "alpha-draft" } });
    fireEvent.click(within(alpha).getByRole("button", { name: "保存账号" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("账号已被其他管理员更新"));
    expect(within(alpha).getByDisplayValue("alpha-draft")).toBeInTheDocument();
    expect(api.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "alpha", expectedUpdatedAt: "version-alpha" }),
    );
  });

  it("keeps account drafts and current-user actions available while room authorization is unavailable", async () => {
    const retry = vi.fn();
    const onDelete = vi.fn();
    const renderView = (ready: boolean) => (
      <UserSaveProvider>
        <UserList
          currentUserId="alpha"
          items={users}
          rooms={ready ? rooms : []}
          roomsReady={ready}
          roomsError={!ready}
          onRetryRooms={retry}
          onDelete={onDelete}
        />
      </UserSaveProvider>
    );
    const rendered = render(renderView(false));
    const alpha = screen.getByLabelText("账号 alpha");
    const beta = screen.getByLabelText("账号 beta");
    expect(within(alpha).getByRole("button", { name: "保存联系电话" })).toBeEnabled();
    expect(within(beta).getByRole("button", { name: "保存账号" })).toBeDisabled();
    expect(within(beta).getByRole("button", { name: "删除账号" })).toBeEnabled();
    fireEvent.change(within(beta).getByDisplayValue("200"), { target: { value: "保留电话" } });
    fireEvent.click(within(beta).getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledOnce();
    rendered.rerender(renderView(true));
    expect(within(beta).getByDisplayValue("保留电话")).toBeInTheDocument();
    api.mutateAsync.mockResolvedValueOnce({ user: users[1] });
    fireEvent.click(within(beta).getByRole("button", { name: "保存账号" }));
    await waitFor(() =>
      expect(api.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ user: expect.objectContaining({ phone: "保留电话", roomIds: ["room-1"] }) }),
      ),
    );
  });

  it("does not block editing an administrator account or deleting when rooms are unavailable", () => {
    const adminAccount = { ...users[1], role: "admin" as const };
    render(
      <UserSaveProvider>
        <UserList
          currentUserId="none"
          items={[adminAccount]}
          rooms={[]}
          roomsReady={false}
          roomsError
          onRetryRooms={vi.fn()}
          onDelete={vi.fn()}
        />
      </UserSaveProvider>,
    );
    expect(screen.getByRole("button", { name: "保存账号" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "删除账号" })).toBeEnabled();
  });

  it("keeps the account list out of a create-draft update", () => {
    const listRenders = vi.fn();
    render(
      <UserSaveProvider>
        <Profiler id="user-list" onRender={listRenders}>
          <UserList currentUserId="none" items={users} rooms={rooms} onDelete={vi.fn()} />
        </Profiler>
        <UserCreateForm rooms={rooms} />
      </UserSaveProvider>,
    );
    const rendersBeforeDraft = listRenders.mock.calls.length;
    const createUsername = screen.getAllByRole("textbox")[8];
    fireEvent.change(createUsername, { target: { value: "new-account" } });
    expect(listRenders).toHaveBeenCalledTimes(rendersBeforeDraft);
  });

  it("rejects a different payload while a shared save is running", async () => {
    const pending = deferred();
    api.mutateAsync.mockReturnValue(pending.promise);
    const { result } = renderHook(useUserSaveAction, { wrapper: UserSaveProvider });
    let first: Promise<void> | undefined;
    await act(async () => {
      first = result.current("alpha", { id: "alpha", user: { phone: "100" }, expectedUpdatedAt: "version-alpha" });
      await Promise.resolve();
    });
    await expect(
      result.current("beta", { id: "beta", user: { phone: "200" }, expectedUpdatedAt: "version-beta" }),
    ).rejects.toThrow("另一个账号正在保存，请等待完成后再试。");
    expect(api.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      id: "alpha",
      user: { phone: "100" },
      expectedUpdatedAt: "version-alpha",
    });
    await act(async () => {
      pending.resolve({ user: users[0] });
      await first;
    });
  });
});

describe("account refresh draft", () => {
  beforeEach(() => api.mutateAsync.mockReset());
  afterEach(cleanup);
  it("retains a dirty account draft when a newer server version arrives until explicitly reloaded", async () => {
    const view = (user: ManagedUser) => (
      <UserSaveProvider>
        <UserList currentUserId="none" items={[user]} rooms={rooms} onDelete={vi.fn()} />
      </UserSaveProvider>
    );
    const rendered = render(view(users[1]));
    fireEvent.change(screen.getByDisplayValue("200"), { target: { value: "未保存电话" } });
    rendered.rerender(view({ ...users[1], phone: "服务器新电话", updatedAt: "version-new" }));
    expect(screen.getByDisplayValue("未保存电话")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("当前输入已保留");
    expect(screen.getByRole("button", { name: "保存账号" })).toBeDisabled();
    expect(api.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并载入最新资料" }));
    expect(screen.getByDisplayValue("服务器新电话")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("服务器新电话"), { target: { value: "核对后的电话" } });
    api.mutateAsync.mockResolvedValueOnce({ user: users[1] });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await waitFor(() =>
      expect(api.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedUpdatedAt: "version-new",
          user: expect.objectContaining({ phone: "核对后的电话" }),
        }),
      ),
    );
  });
  it("keeps the just-saved values while the list still contains its older response", async () => {
    const savedUser = { ...users[1], phone: "已保存电话", updatedAt: "version-new" };
    const view = (user: ManagedUser) => (
      <UserSaveProvider>
        <UserList currentUserId="none" items={[user]} rooms={rooms} onDelete={vi.fn()} />
      </UserSaveProvider>
    );
    const rendered = render(view(users[1]));
    fireEvent.change(screen.getByDisplayValue("200"), { target: { value: savedUser.phone } });
    api.mutateAsync.mockResolvedValueOnce({ user: savedUser });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存账号" })).toBeEnabled());
    expect(screen.getByDisplayValue(savedUser.phone)).toBeInTheDocument();
    rendered.rerender(view(savedUser));
    expect(screen.getByDisplayValue(savedUser.phone)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
