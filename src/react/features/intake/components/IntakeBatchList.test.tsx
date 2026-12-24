import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TableProps } from "antd";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createIntakeDraft } from "../../../../domain/intake";
import type { IntakeBatchListItem, IntakeListParams } from "../../../api/contracts";
import { IntakeBatchList } from "./IntakeBatchList";
import { intakeBatchColumns } from "./intakeBatchColumns";

const counts = vi.hoisted(() => ({ tables: 0, cells: 0 }));
vi.mock("../../../components/ui", () => ({
  CommandBar: ({ primaryAction, context }: { primaryAction?: React.ReactNode; context?: React.ReactNode }) => (
    <>
      {context}
      {primaryAction}
    </>
  ),
  DataTable: ({ columns, dataSource }: TableProps<IntakeBatchListItem>) => {
    counts.tables += 1;
    return (
      <div>
        {dataSource?.map((item, row) => (
          <div key={item.id}>
            {columns?.map((column, index) => {
              if (!("render" in column) || !column.render) return null;
              counts.cells += 1;
              const cell = column.render(undefined, item, row);
              return row === 0 && isValidElement(cell) ? <span key={index}>{cell}</span> : null;
            })}
          </div>
        ))}
      </div>
    );
  },
}));
vi.mock("./IntakeSummaryExport", () => ({ IntakeSummaryExport: () => null }));
vi.mock("./IntakeStatistics", () => ({ IntakeStatistics: () => null }));
vi.mock("../../../components/ProjectPeopleCopyButton", () => ({
  ProjectPeopleCopyProvider: ({ children }: { children: React.ReactNode }) => children,
  ProjectPeopleCopyButton: () => null,
}));
vi.mock("../../quarantine/IntakeQuarantineStatus", () => ({ IntakeQuarantineStatus: () => null }));

const items = Array.from({ length: 100 }, (_, index) => ({
  ...createIntakeDraft("测试"),
  id: String(index),
  batchNo: `批次${index}`,
}));
const selectedItems: IntakeBatchListItem[] = [];
const params: IntakeListParams = { limit: 100, offset: 0 };
const filters: Record<string, string[]> = {};
const callbacks = () => ({
  onClearSelection: () => {},
  onToggleAll: () => {},
  onTogglePage: () => {},
  onToggleItem: () => {},
  onSort: () => {},
  onFilter: () => {},
  onFiltersChange: () => {},
  onPrint: () => {},
  onMarkPrinted: () => {},
  onReceive: () => {},
  onReceiptHistory: () => {},
  onRevertPrint: () => {},
  onEdit: () => {},
  onDelete: () => {},
  onPage: () => {},
  onPageSize: () => {},
});
const props = {
  total: 100,
  selectedItems,
  items,
  blocked: false,
  refreshing: false,
  selectingAll: false,
  allFilteredSelected: false,
  bulkNotice: "",
  bulkNoticeKind: "info" as const,
  markingPrinted: false,
  markingReceived: false,
  revertingPrint: false,
  printDisabledReason: "",
  page: 1,
  pageSize: 100,
  params,
  filters,
};

it("keeps exactly the ten pending-batch fields between selection and actions", () => {
  const columns = intakeBatchColumns({
    ...callbacks(),
    wide: false,
    selectedIds: new Set(),
    total: 1,
    allFilteredSelected: false,
    selectionBlocked: false,
    actionBlocked: false,
    filters,
    params,
  });
  const keys = columns?.map((column) => column.key);
  expect(keys).toEqual([
    "selection",
    "intakeDate",
    "roomName",
    "purchaseOrderNo",
    "batchNo",
    "pi",
    "owner",
    "strainStandard",
    "quantity",
    "supplier",
    "status",
    "actions",
  ]);
});

describe("IntakeBatchList render isolation", () => {
  afterEach(cleanup);
  beforeEach(() => {
    counts.tables = 0;
    counts.cells = 0;
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addListener: () => {}, removeListener: () => {} });
  });
  it("shows the purchase ID from a legacy DC value without displaying the order ID or changing the row", () => {
    const original = { ...items[0], purchaseOrderNo: "DC202611022948607" };
    const before = structuredClone(original);
    render(<IntakeBatchList {...props} {...callbacks()} items={[original]} total={1} />);
    expect(screen.getByText("C2026110229486")).toBeInTheDocument();
    expect(screen.queryByText("DC202611022948607")).not.toBeInTheDocument();
    expect(original).toEqual(before);
  });
  it("skips unrelated parent updates and uses the latest committed callbacks", () => {
    const oldEdit = vi.fn();
    const newEdit = vi.fn();
    const onDelete = vi.fn();
    const { rerender } = render(<IntakeBatchList {...props} {...callbacks()} onEdit={oldEdit} />);
    const initial = { ...counts };
    rerender(<IntakeBatchList {...props} {...callbacks()} onEdit={newEdit} onDelete={onDelete} />);
    expect(counts.tables - initial.tables).toBe(0);
    expect(counts.cells - initial.cells).toBe(0);
    fireEvent.click(screen.getAllByRole("button", { name: /编\s*辑/ })[0]);
    expect(oldEdit).not.toHaveBeenCalled();
    expect(newEdit).toHaveBeenCalledWith(items[0]);
    fireEvent.click(screen.getAllByRole("button", { name: /删\s*除/ })[0]);
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(items[0]);
  });

  it("updates rows, selection and blocked controls when their inputs change", () => {
    const { rerender } = render(<IntakeBatchList {...props} {...callbacks()} />);
    const initial = { ...counts };
    expect(screen.getByText("未打印")).toBeInTheDocument();
    const changedItems = [{ ...items[0], batchNo: "更新批次", status: "printed" as const }, ...items.slice(1)];
    rerender(<IntakeBatchList {...props} {...callbacks()} items={changedItems} selectedItems={[changedItems[0]]} />);
    expect(counts.tables - initial.tables).toBe(1);
    expect(screen.getByText("已打印")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择 更新批次" })).toBeChecked();
    rerender(
      <IntakeBatchList {...props} {...callbacks()} items={changedItems} selectedItems={[changedItems[0]]} blocked />,
    );
    expect(screen.getByRole("checkbox", { name: "选择 更新批次" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /编\s*辑/ })[0]).toBeDisabled();
    expect(screen.getByRole("region", { name: "待接收批次列表" })).toHaveAttribute("aria-busy", "false");
  });

  it("keeps current-page selection separate from selecting all filtered rows", () => {
    const onTogglePage = vi.fn();
    const onToggleAll = vi.fn();
    const onFiltersChange = vi.fn();
    const page = items.slice(0, 2);
    render(
      <IntakeBatchList
        {...props}
        {...callbacks()}
        items={page}
        filters={{ intakeDate: [""], status: ["pending_print"] }}
        selectedItems={[items[0], items[5]]}
        onToggleAll={onToggleAll}
        onTogglePage={onTogglePage}
        onFiltersChange={onFiltersChange}
      />,
    );
    expect(screen.queryByText(/本页已选/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "选择本页" }));
    expect(onTogglePage).toHaveBeenCalledExactlyOnceWith(page, true);
    expect(onToggleAll).not.toHaveBeenCalled();
    expect(screen.getByText("日期：待定")).toBeInTheDocument();
    expect(screen.getByText("状态：未打印")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(onFiltersChange).toHaveBeenCalledExactlyOnceWith({});
  });

  it("shows and blocks print preparation until the owned job finishes", () => {
    const onPrint = vi.fn();
    const targets = [items[0]];
    const view = render(
      <IntakeBatchList {...props} {...callbacks()} selectedItems={targets} onPrint={onPrint} preparingPrint />,
    );
    const pending = screen.getByRole("button", { name: /正在准备笼卡/ });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(onPrint).not.toHaveBeenCalled();
    view.rerender(<IntakeBatchList {...props} {...callbacks()} selectedItems={targets} onPrint={onPrint} />);
    fireEvent.click(screen.getByRole("button", { name: "打印笼卡" }));
    expect(onPrint).toHaveBeenCalledExactlyOnceWith(targets);
  });

  it("shows current cards and progress, replacing edit and delete with history after a partial receipt", () => {
    const onReceiptHistory = vi.fn();
    const partial = {
      ...items[0],
      quantity: 20,
      receivedQuantity: 7,
      remainingQuantity: 13,
      remainingCardCount: 3,
      status: "pending_print" as const,
    };
    const shared = { ...props, ...callbacks(), total: 1, onReceiptHistory };
    const view = render(<IntakeBatchList {...shared} items={[partial]} selectedItems={[partial]} />);
    expect(screen.getByText("已收 7 只")).toBeVisible();
    expect(screen.getByText("剩余 13 只")).toBeVisible();
    expect(screen.getByText("未打印")).toBeVisible();
    expect(screen.getByText("本轮 3 张")).toBeVisible();
    expect(screen.getByText(/确认已打印本轮新码/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /编\s*辑|删\s*除/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "接收记录" }));
    expect(onReceiptHistory).toHaveBeenCalledExactlyOnceWith(partial);
    const reverted = { ...partial, receivedQuantity: 0, remainingQuantity: 20, status: "printed" as const };
    view.rerender(<IntakeBatchList {...shared} items={[reverted]} />);
    expect(screen.queryByRole("button", { name: "接收记录" })).toBeNull();
    expect(screen.getByRole("button", { name: /编\s*辑/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /删\s*除/ })).toBeDisabled();
    expect(screen.getByText("已打印")).toBeVisible();
  });
});
