import type * as Antd from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuarantinePool } from "./QuarantinePool";

const api = vi.hoisted(() => ({ load: vi.fn() }));
const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../api/session", () => ({
  useSession: () => ({ data: { user: { id: "admin", role: "admin", roomIds: [] } } }),
}));
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestJson: (url: string) => {
    const params = new URLSearchParams(url.split("?")[1]);
    const limit = Number(params.get("limit"));
    const offset = Number(params.get("offset"));
    return api.load(offset / limit + 1, limit, offset);
  },
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));
vi.mock("../../components/ui", () => ({
  CommandBar: ({ title, filters, primaryAction }: { title: string; filters: ReactNode; primaryAction: ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {filters}
      {primaryAction}
    </div>
  ),
  HelpPopover: () => null,
  ListRefreshStatus: () => null,
}));
vi.mock("antd", async (importOriginal) => {
  const original = await importOriginal<typeof Antd>();
  return {
    ...original,
    Table: ({
      dataSource,
      rowSelection,
      pagination,
    }: {
      dataSource: Array<{ id: string; quarantineStatus: string }>;
      rowSelection: {
        onChange: (keys: string[], rows: typeof dataSource) => void;
        getCheckboxProps: (row: (typeof dataSource)[number]) => { disabled: boolean };
      };
      pagination: { onChange: (page: number) => void; current: number };
    }) => (
      <div>
        {dataSource.map((row) => (
          <button
            key={row.id}
            disabled={rowSelection.getCheckboxProps(row).disabled}
            onClick={() => rowSelection.onChange([row.id], [row])}
          >
            {row.id}
          </button>
        ))}
        <span>显示第 {pagination.current} 页</span>
        <button onClick={() => pagination.onChange(2)}>下一页</button>
      </div>
    ),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  api.load.mockReset();
});

it("disables selection and selected batch creation while a failed page retains old rows", async () => {
  api.load.mockImplementation(async (page: number) => {
    await Promise.resolve();
    if (page === 2) throw new Error("第二页失败");
    return { items: [{ id: "旧动物", quarantineStatus: "待检疫" }], page: { offset: 0, limit: 20, total: 60 } };
  });
  const create = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QuarantinePool onCreate={create} onNew={vi.fn()} onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "旧动物" }));
  expect(api.load).toHaveBeenCalledWith(1, 20, 0);
  const createButton = screen.getByRole("button", { name: /用所选动物新建检疫批次/ });
  expect(createButton).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText(/第二页失败，暂显示上次结果/);
  expect(api.load).toHaveBeenCalledWith(2, 20, 20);
  expect(screen.getByRole("button", { name: "旧动物" })).toBeDisabled();
  expect(createButton).toBeDisabled();
  expect(screen.getByText("显示第 1 页")).toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
});

it("shows a retryable initial failure without an empty table", async () => {
  api.load.mockRejectedValue(new Error("首次失败"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QuarantinePool onCreate={vi.fn()} onNew={vi.fn()} onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("heading", { name: "检疫批次" })).toBeInTheDocument();
  await screen.findByText("首次失败");
  expect(screen.queryByRole("button", { name: "下一页" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /重\s*试/ })).toBeEnabled();
});

it("uses the selected animal's earliest actual receipt date when creating a quarantine batch", async () => {
  api.load.mockResolvedValue({
    items: [
      {
        id: "已接收动物",
        quarantineStatus: "待检疫",
        intakeDate: "2026-09-02",
        receiptDate: "2026-09-04",
        receiptDateSource: "actual",
      },
    ],
    page: { offset: 0, limit: 20, total: 1 },
  });
  const create = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QuarantinePool onCreate={create} onNew={vi.fn()} onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "已接收动物" }));
  fireEvent.click(screen.getByRole("button", { name: /用所选动物新建检疫批次/ }));
  expect(create).toHaveBeenCalledWith([
    expect.objectContaining({ intakeId: "已接收动物", intakeDate: "2026-09-04", receiptDateSource: "actual" }),
  ]);
});

it("keeps mobile selections across pages and selects only eligible rows on the current page", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  api.load.mockImplementation((page: number) =>
    Promise.resolve({
      items: [
        { id: "eligible-" + page, batchNo: "批次" + page, quarantineStatus: "待检疫" },
        ...Array.from({ length: page === 1 ? 9 : 1 }, (_, index) => ({
          id: `ineligible-${page}-${index}`,
          batchNo: `不可选${page}-${index}`,
          quarantineStatus: "已检疫",
        })),
      ],
      page: { offset: (page - 1) * 10, limit: 10, total: 12 },
    }),
  );
  const create = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QuarantinePool onCreate={create} onNew={vi.fn()} onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("checkbox", { name: "全选当前页待检疫动物" }));
  expect(api.load).toHaveBeenCalledWith(1, 10, 0);
  expect(screen.getAllByRole("article")).toHaveLength(10);
  const first = screen.getByRole("article", { name: "第 1 条记录" });
  expect(
    within(first)
      .getAllByRole("term")
      .map((label) => label.textContent),
  ).toEqual(["接收日期", "课题组", "检疫状态", "数量", "关联检疫批次"]);
  expect(screen.getByRole("checkbox", { name: "选择不可选1-0" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("批次2");
  expect(api.load).toHaveBeenCalledWith(2, 10, 10);
  expect(screen.getAllByRole("article")).toHaveLength(2);
  const onPage = screen.getByRole("checkbox", { name: "全选当前页待检疫动物" });
  expect(onPage).not.toBeChecked();
  fireEvent.click(onPage);
  expect(screen.getByRole("button", { name: /用所选动物新建检疫批次（2）/ })).toBeEnabled();
  fireEvent.click(onPage);
  fireEvent.click(screen.getByRole("button", { name: /用所选动物新建检疫批次（1）/ }));
  expect(create).toHaveBeenCalledWith([expect.objectContaining({ intakeId: "eligible-1" })]);
});
