import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TableColumnsType } from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IsolatedAntStyles } from "../../../test/IsolatedAntStyles";
import { ApiError } from "../../api/client";
import type { PrincipalIdentity, SessionUser } from "../../api/contracts";
import { UiProvider } from "../../state/ui";
import { PrincipalIdentitiesView } from "./PrincipalIdentitiesView";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }),
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));

const state = vi.hoisted(() => ({
  data: undefined as { items: PrincipalIdentity[] } | undefined,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../../api/administration", () => ({
  usePrincipalIdentities: () => ({
    data: state.data,
    isPending: false,
    isError: state.isError,
    isFetching: state.isFetching,
    refetch: state.refetch,
  }),
  useSavePrincipalIdentity: () => ({ mutateAsync: state.save }),
}));
vi.mock("../../components/ui", () => ({
  CommandBar: ({ title, actions, context }: { title: string; actions: ReactNode; context: ReactNode }) => (
    <>
      <h2>{title}</h2>
      {context}
      {actions}
    </>
  ),
  DataTable: ({
    columns,
    dataSource,
  }: {
    columns: TableColumnsType<PrincipalIdentity>;
    dataSource: PrincipalIdentity[];
  }) => (
    <div>
      {dataSource.map((item) => (
        <div key={item.pi}>
          {item.pi}
          {columns[1].render?.(item.principalType, item, 0) as ReactNode}
        </div>
      ))}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  state.refetch.mockReset();
  state.save.mockReset();
});

beforeEach(() => {
  state.isError = false;
  state.isFetching = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function renderIdentities() {
  const client = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <UiProvider>
        <PrincipalIdentitiesView user={{ id: "admin", role: "admin" } as SessionUser} />
      </UiProvider>
    </QueryClientProvider>
  );
  const view = render(tree(), { wrapper: IsolatedAntStyles });
  return () => view.rerender(tree());
}

it("retains the draft and its original version while searching, and keeps the pending row locked after remount", async () => {
  const item: PrincipalIdentity = { pi: "甲", principalType: "independent", freeCageAllowance: 10, updatedAt: "v1" };
  state.data = { items: [item, { ...item, pi: "乙" }] };
  let finish!: () => void;
  const request = new Promise<void>((resolve) => {
    finish = resolve;
  });
  state.save.mockReturnValue(request);
  renderIdentities();
  const select = screen.getByRole("combobox", { name: "甲 的负责人身份" });
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText("PI"));
  const search = screen.getByRole("searchbox", { name: "检索项目负责人" });
  const searchFor = (value: string) => fireEvent.change(search, { target: { value } });
  const saveLabel = "保存 甲 的负责人身份";
  searchFor("乙");
  expect(screen.queryByRole("button", { name: saveLabel })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "仅看未保存（1）" }));
  expect(screen.getByText("保存后每天免费 20 笼")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: saveLabel }));
  expect(state.save).toHaveBeenCalledExactlyOnceWith({ ...item, principalType: "pi", freeCageAllowance: 20 });
  searchFor("乙");
  searchFor("");
  expect(screen.getByRole("button", { name: saveLabel })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "甲 的负责人身份" })).toBeDisabled();
  await act(async () => {
    finish();
    await request;
  });
  expect(screen.getByRole("button", { name: saveLabel })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "甲 的负责人身份" })).toBeEnabled();
  expect(screen.queryByText("未保存")).toBeNull();
});

it("requires a change and keeps a first-time edit at its original empty version across a conflict", async () => {
  const item: PrincipalIdentity = { pi: "甲", principalType: "independent", freeCageAllowance: 10, updatedAt: "" };
  state.data = { items: [item] };
  state.save.mockRejectedValueOnce(new ApiError("身份记录已更新，请重试", 409, {}));
  const rerender = renderIdentities();
  const save = screen.getByRole("button", { name: "保存 甲 的负责人身份" });
  const select = screen.getByRole("combobox", { name: "甲 的负责人身份" });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText("PI"));
  expect(save).toBeEnabled();
  fireEvent.click(save);
  expect(await screen.findByText("身份记录已更新，请重试")).toBeVisible();
  expect(state.save).toHaveBeenCalledExactlyOnceWith({ ...item, principalType: "pi", freeCageAllowance: 20 });

  fireEvent.click(screen.getByRole("button", { name: "刷新核对" }));
  expect(state.refetch).toHaveBeenCalledOnce();
  state.isFetching = true;
  rerender();
  expect(save).toBeDisabled();
  state.data = { items: [{ ...item, updatedAt: "v2" }] };
  state.isFetching = false;
  rerender();
  expect(screen.getByRole("alert")).toHaveTextContent("此身份已更新");
  expect(select).toBeDisabled();
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(state.save).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "放弃 甲 的修改" }));
  expect(select).toBeEnabled();
  expect(save).toBeDisabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps identities visible and read-only after refresh failure, then allows retry", async () => {
  state.data = { items: [{ pi: "测试负责人", principalType: "pi", freeCageAllowance: 20, updatedAt: "v1" }] };
  const rerender = renderIdentities();
  const save = screen.getByRole("button", { name: "保存 测试负责人 的负责人身份" });
  expect(save).toBeDisabled();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "测试负责人 的负责人身份" }));
  fireEvent.click(await screen.findByText("独立科研人员"));
  expect(save).toBeEnabled();
  state.isError = true;
  rerender();
  expect(screen.getByText("测试负责人")).toBeInTheDocument();
  expect(screen.getByText("负责人身份更新失败，暂显示上次结果")).toBeInTheDocument();
  expect(save).toBeDisabled();
  expect(screen.getByLabelText("测试负责人 的负责人身份")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
  expect(state.refetch).toHaveBeenCalledOnce();
  expect(state.save).not.toHaveBeenCalled();
  state.isError = false;
  rerender();
  expect(save).toBeEnabled();
  expect(screen.getByText("保存后每天免费 10 笼")).toBeVisible();
});

it("shows a retryable first failure rather than an empty table", () => {
  state.data = undefined;
  state.isError = true;
  renderIdentities();
  expect(screen.getByText("负责人身份加载失败")).toBeInTheDocument();
  expect(screen.queryByText("当前没有匹配的项目负责人。")).not.toBeInTheDocument();
});
