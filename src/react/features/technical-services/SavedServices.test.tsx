import { IsolatedAntStyles } from "../../../test/IsolatedAntStyles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Antd from "antd";
import type * as Ui from "../../components/ui";
import type { ListPresentation } from "../../components/ui/useListPresentation";

import type { TechnicalServiceSheet } from "../../../contracts/technicalServices";
import { WorkspaceMemory } from "../../state/workspaceMemory";
import { SavedServices } from "./SavedServices";

const api = vi.hoisted(() => ({
  isError: false,
  isFetching: false,
  mutationPending: false,
  items: [] as TechnicalServiceSheet[],
  lastParams: {},
  mutation: vi.fn<() => Promise<unknown>>(),
  total: 0,
  detailLoading: false,
  detailError: false,
  detailRefetch: vi.fn(),
  tableRenders: 0,
  cellRenders: 0,
}));

vi.mock("../../api/technicalServices", () => ({
  useServiceList: (params: Record<string, unknown>) => {
    api.lastParams = params;
    return {
      data: { items: api.items, page: { total: api.total } },
      isError: api.isError,
      isFetching: api.isFetching,
      isPending: false,
      isPlaceholderData: false,
      refetch: vi.fn(),
    };
  },
  useServiceMutation: () => ({ isPending: api.mutationPending, mutateAsync: api.mutation }),
  useServiceDetail: (id: string) => ({
    data: id && !api.detailLoading && !api.detailError ? { item: api.items.find((item) => item.id === id) } : undefined,
    isFetching: Boolean(id) && api.detailLoading,
    isError: Boolean(id) && api.detailError,
    error: new Error("详情不可用"),
    refetch: api.detailRefetch,
  }),
}));

vi.mock("../../state/ui", () => ({ useNavigationGuard: () => ({ current: null }) }));
vi.mock("../../hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));

vi.mock("antd", async (importOriginal) => {
  const original = await importOriginal<typeof Antd>();
  function Modal({
    afterClose,
    cancelText = "取消",
    children,
    footer,
    okText = "确定",
    onCancel,
    onOk,
    open,
    title,
  }: {
    afterClose?: () => void;
    cancelText?: string;
    children: ReactNode;
    footer?: ReactNode | null;
    okText?: string;
    onCancel?: () => void;
    onOk?: () => void;
    open: boolean;
    title?: ReactNode;
  }) {
    const wasOpen = useRef(open);
    useEffect(() => {
      if (wasOpen.current && !open) afterClose?.();
      wasOpen.current = open;
    }, [afterClose, open]);
    if (!open) return null;
    return (
      <div className="ant-modal">
        <div>{title}</div>
        <button aria-label="关闭弹窗" onClick={onCancel} />
        {children}
        {footer === null
          ? null
          : footer || (
              <>
                <original.Button onClick={onCancel}>{cancelText}</original.Button>
                <original.Button onClick={onOk}>{okText}</original.Button>
              </>
            )}
      </div>
    );
  }
  return { ...original, Modal };
});

vi.mock("./ServiceColumnTitle", () => ({
  ServiceColumnTitle: ({ label, onFilter }: { label: string; onFilter: (values: string[]) => void }) => (
    <button type="button" onClick={() => onFilter(["2026-10"])}>
      {label}筛选
    </button>
  ),
}));

vi.mock("./ServiceEditor", () => ({
  ServiceEditor: ({ initial, onSaved }: { initial: TechnicalServiceSheet; onSaved: () => void }) => (
    <>
      <span data-testid="snapshot-version">{initial.priceSnapshot?.version}</span>
      <button onClick={onSaved}>完成保存</button>
    </>
  ),
}));

vi.mock("./ServiceDetails", () => ({ ServiceDetails: () => null }));

vi.mock("../../components/ui", async (importOriginal) => {
  const original = await importOriginal<typeof Ui>();
  return {
    ...original,
    DataTable: ({
      columns,
      dataSource,
      size,
    }: {
      columns: Array<{
        key?: string;
        dataIndex?: keyof TechnicalServiceSheet;
        render?: (_value: unknown, row: TechnicalServiceSheet) => ReactNode;
        title: ReactNode;
      }>;
      dataSource?: TechnicalServiceSheet[];
      size?: string;
    }) => {
      api.tableRenders += 1;
      return (
        <div data-size={size}>
          {columns.map((column, index) => (
            <span key={column.key || index}>{column.title}</span>
          ))}
          {(dataSource || []).map((row) => (
            <div key={row.id}>
              {columns.map((column, index) => {
                api.cellRenders += 1;
                return (
                  <span key={column.key || index}>
                    {column.render?.(column.dataIndex ? row[column.dataIndex] : undefined, row)}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      );
    },
  };
});

vi.mock("../../components/WorkspaceUi", async () => {
  const { ColumnSettings } = await import("../../components/ui/ColumnSettings");
  return {
    PageSkeleton: ({ label }: { label: string }) => <div>{label}加载中</div>,
    PageState: ({ title, retry }: { title: string; retry: () => void }) => (
      <div>
        {title}
        <button onClick={retry}>重新加载</button>
      </div>
    ),
    Pager: ({
      page,
      onPage,
      presentation,
    }: {
      page: number;
      onPage: (next: number) => void;
      presentation: ListPresentation;
    }) => (
      <>
        <ColumnSettings view={presentation} />
        <button type="button" onClick={() => onPage(page + 1)}>
          第 {page} 页
        </button>
      </>
    ),
  };
});

function sheet(id: string, protectedSheet = false): TechnicalServiceSheet {
  return {
    id,
    month: "2026-10",
    iacuc: `IACUC-${id}`,
    facility: "zhujiang",
    customerType: "internal",
    serviceId: "service-1",
    serviceName: "细胞培养",
    unit: "次",
    unitPrice: 10,
    project: "项目",
    pi: "负责人",
    owner: "负责人",
    funding: "经费",
    manager: "管理员",
    notes: "",
    updatedAt: "2026-10-17T00:00:00Z",
    rows: [],
    totalAmount: 10,
    totalQuantity: 1,
    serviceDayCount: 1,
    protected: protectedSheet,
  };
}

function workspace(memory: Map<string, unknown>, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <WorkspaceMemory.Provider value={memory}>
        <SavedServices />
      </WorkspaceMemory.Provider>
    </QueryClientProvider>
  );
}

function view(memory = new Map<string, unknown>()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    memory,
    client,
    ...render(workspace(memory, client), { wrapper: IsolatedAntStyles }),
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  api.items = [sheet("open"), sheet("protected", true)];
  api.isError = false;
  api.isFetching = false;
  api.mutationPending = false;
  api.total = 21;
  api.lastParams = {};
  api.mutation.mockReset();
  api.mutation.mockResolvedValue({});
  api.detailLoading = false;
  api.detailError = false;
  api.detailRefetch.mockReset();
  api.tableRenders = 0;
  api.cellRenders = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
});

describe("SavedServices", () => {
  it("isolates the 100-row table from preview and detail state changes", () => {
    api.items = Array.from({ length: 100 }, (_, i) => sheet(String(i)));
    api.total = 100;
    api.detailLoading = true;
    const rendered = view();
    const initialTable = api.tableRenders;
    const initialCells = api.cellRenders;
    // Check all action labels in a single pass. Limit interaction queries to their row or dialog.
    const rows = rendered.container.querySelectorAll<HTMLElement>('[aria-label^="IACUC-"][aria-label$="操作"]');
    expect(rows).toHaveLength(100);
    expect(Array.from(rows, (row) => row.getAttribute("aria-label"))).toEqual(
      api.items.map((item) => `${item.iacuc}操作`),
    );
    const closeModal = (title: string) => {
      const modal = within(rendered.container.querySelector<HTMLElement>(".ant-modal")!);
      expect(modal.getByText(title)).toBeInTheDocument();
      fireEvent.click(modal.getByLabelText("关闭弹窗"));
    };
    const actions = within(rows[0]);
    fireEvent.click(actions.getByRole("button", { name: /预\s*览/ }));
    api.detailLoading = false;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    closeModal("技术服务明细预览");
    fireEvent.click(actions.getByRole("button", { name: /删\s*除/ }));
    closeModal("删除技术服务明细");
    expect([api.tableRenders - initialTable, api.cellRenders - initialCells]).toEqual([0, 0]);
  });

  it("updates row actions when the list refreshes, fails, or receives newer rows", async () => {
    const rendered = view();
    const buttons = () => screen.getAllByRole("button", { name: /删\s*除/ });
    expect(buttons()[0]).toBeEnabled();
    expect(buttons()[1]).toBeDisabled();
    api.isFetching = true;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(buttons()[0]).toBeDisabled();
    api.isFetching = false;
    api.items = [sheet("new", true)];
    api.items[0].updatedAt = "new-version";
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(buttons()[0]).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /编\s*辑/ }));
    expect(screen.getByText("技术服务明细")).toBeInTheDocument();
    fireEvent.click(within(screen.getByText("技术服务明细").closest(".ant-modal")!).getByLabelText("关闭弹窗"));
    api.items = [{ ...api.items[0], protected: false }];
    rendered.rerender(workspace(rendered.memory, rendered.client));
    fireEvent.click(buttons()[0]);
    fireEvent.click(
      within(screen.getByText("删除技术服务明细").closest(".ant-modal")!).getByRole("button", { name: /删\s*除/ }),
    );
    await waitFor(() =>
      expect(api.mutation).toHaveBeenCalledWith({
        kind: "delete",
        sheet: expect.objectContaining({ id: "new", updatedAt: "new-version" }),
      }),
    );
    api.isError = true;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
  });
  it("opens edit immediately, retries detail failure, and ignores late data after close", async () => {
    api.items[0].priceSnapshot = {
      id: "service-1",
      name: "原价格",
      unit: "次",
      internalPrice: 10,
      externalPrice: 20,
      version: "old-price",
      source: "test",
      notes: "",
    };
    api.detailLoading = true;
    const rendered = view();
    fireEvent.click(screen.getAllByRole("button", { name: /编\s*辑/ })[0]);
    expect(screen.getByText("技术服务明细编辑加载中")).toBeInTheDocument();
    fireEvent.click(within(screen.getByText("技术服务明细").closest(".ant-modal")!).getByLabelText("关闭弹窗"));
    await waitFor(() => expect(screen.queryByText("技术服务明细编辑加载中")).not.toBeInTheDocument());
    api.detailLoading = false;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.queryByTestId("snapshot-version")).not.toBeInTheDocument();

    api.detailError = true;
    fireEvent.click(screen.getAllByRole("button", { name: /编\s*辑/ })[0]);
    expect(screen.getByText("技术服务明细读取失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(api.detailRefetch).toHaveBeenCalledOnce();
    api.detailError = false;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.getByTestId("snapshot-version")).toHaveTextContent("old-price");
    api.detailLoading = true;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.getByTestId("snapshot-version")).toHaveTextContent("old-price");
  });

  it("opens preview with loading and does not reopen it when the detail arrives after close", () => {
    api.detailLoading = true;
    const rendered = view();
    fireEvent.click(screen.getAllByRole("button", { name: /预\s*览/ })[0]);
    expect(screen.getByText("技术服务明细预览加载中")).toBeInTheDocument();
    fireEvent.click(within(screen.getByText("技术服务明细预览").closest(".ant-modal")!).getByLabelText("关闭弹窗"));
    api.detailLoading = false;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.queryByText("技术服务明细预览加载中")).not.toBeInTheDocument();
    expect(screen.queryByText("技术服务明细预览")).not.toBeInTheDocument();
  });
  it("remembers paging, filters and density, and lets users remove or clear applied filters", async () => {
    const rendered = view();
    fireEvent.click(screen.getByRole("button", { name: "月份筛选" }));
    expect(screen.getByText("月份：2026-10")).toBeInTheDocument();
    const tag = screen.getByText("月份：2026-10").closest(".ant-tag");
    fireEvent.click(tag!.querySelector<HTMLElement>(".ant-tag-close-icon")!);
    await waitFor(() => expect(screen.queryByText("月份：2026-10")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "月份筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "清除全部筛选" }));
    await waitFor(() => expect(screen.queryByText("月份：2026-10")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^列设置/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "紧凑" }));
    fireEvent.click(screen.getByRole("button", { name: "第 1 页" }));
    rendered.unmount();
    view(rendered.memory);

    expect(api.lastParams).toMatchObject({ limit: 20, offset: 20, columnFilters: {} });
    expect(document.querySelector("[data-size]")).toHaveAttribute("data-size", "small");
  });

  it("restores the scroll snapshot saved by the matching workspace view key", async () => {
    const memory = new Map<string, unknown>([["technical-service-saved:scroll", 128]]);
    const workspace = document.createElement("div");
    workspace.dataset.ui = "workspace";
    workspace.style.overflowY = "auto";
    document.body.append(workspace);
    view(memory);
    await waitFor(() => expect(workspace).toHaveProperty("scrollTop", 128));
    workspace.remove();
  });

  it("restores edit trigger focus without duplicating the editor result and keeps errors separate", async () => {
    const rendered = view();
    const edit = screen.getAllByRole("button", { name: /编\s*辑/ })[0];
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole("button", { name: "完成保存" }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(operationFeedback.success).not.toHaveBeenCalledWith("技术服务明细已保存", expect.anything());
    await waitFor(() => expect(edit).toHaveFocus());

    api.isError = true;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("明细列表读取失败"));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    api.isError = false;
    rendered.rerender(workspace(rendered.memory, rendered.client));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    api.mutation.mockRejectedValueOnce(new Error("删除失败"));
    fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[0]);
    fireEvent.click(
      within(screen.getByText("删除技术服务明细").closest(".ant-modal")!).getByRole("button", { name: /删\s*除/ }),
    );
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("删除失败"));
    expect(api.mutation).toHaveBeenLastCalledWith({
      kind: "delete",
      sheet: expect.objectContaining({ id: "open", updatedAt: "2026-10-17T00:00:00Z" }),
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /删\s*除/ })[1]).toBeDisabled();
    fireEvent.click(
      within(screen.getByText("删除技术服务明细").closest(".ant-modal")!).getByRole("button", { name: /取\s*消/ }),
    );
    fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[0]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["resolve", "reject"] as const)(
    "ignores a retired deletion's late %s after another confirmation opens",
    async (completion) => {
      let resolve!: (value: unknown) => void;
      let reject!: (reason: Error) => void;
      const pending = new Promise<unknown>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      api.mutation.mockReturnValueOnce(pending);
      api.items = [
        { ...sheet("first"), serviceName: "服务 A" },
        { ...sheet("second"), serviceName: "服务 B" },
      ];
      operationFeedback.success.mockClear();
      view();
      fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[0]);
      const firstDialog = screen.getByText("删除技术服务明细").closest<HTMLElement>(".ant-modal")!;
      fireEvent.click(within(firstDialog).getByRole("button", { name: /删\s*除/ }));
      expect(api.mutation).toHaveBeenCalledWith({ kind: "delete", sheet: expect.objectContaining({ id: "first" }) });
      fireEvent.click(within(firstDialog).getByRole("button", { name: /取\s*消/ }));
      fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[1]);
      const secondDialog = screen.getByText("删除技术服务明细").closest(".ant-modal")!;
      expect(secondDialog).toHaveTextContent("服务 B");
      await act(async () => {
        if (completion === "resolve") resolve({});
        else reject(new Error("服务 A 删除失败"));
        await pending.catch(() => {});
      });
      expect(screen.getByText("删除技术服务明细").closest(".ant-modal")).toBe(secondDialog);
      expect(secondDialog).toHaveTextContent("服务 B");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(operationFeedback.success).not.toHaveBeenCalled();
      expect(api.mutation).toHaveBeenCalledOnce();
    },
  );

  it("returns to the final available page after deletion reduces the result count", async () => {
    api.mutation.mockImplementation(() => {
      api.items = [];
      api.total = 20;
      return Promise.resolve();
    });
    view();
    fireEvent.click(screen.getByRole("button", { name: "第 1 页" }));
    await waitFor(() => expect(api.lastParams).toMatchObject({ offset: 20 }));
    fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[0]);
    fireEvent.click(
      within(screen.getByText("删除技术服务明细").closest(".ant-modal")!).getByRole("button", { name: /删\s*除/ }),
    );
    await waitFor(() => expect(api.lastParams).toMatchObject({ offset: 0 }));
  });
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));
