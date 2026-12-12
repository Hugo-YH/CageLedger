import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DataTable } from "./DataTable";
import { SelectionCheckbox } from "./SelectionCheckbox";
import { ResponsiveSelect } from "./ResponsiveSelect";
import { useMediaQuery } from "../../hooks/useMediaQuery";

vi.mock("../../hooks/useIsMobileLayout", () => ({ useIsMobileLayout: () => true }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("defaults to 10 rows on mobile when a list omits the page size", () => {
  const onPage = vi.fn();
  render(
    <DataTable
      rowKey="id"
      dataSource={[]}
      mobileSummary={["id"]}
      pagination={{ current: 1, total: 21, onChange: onPage }}
    />,
  );
  expect(screen.getByRole("button", { name: "第 1 页，共 3 页" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(onPage).toHaveBeenCalledWith(2, 10);
});

it("preserves the record id, formatting, selection, pagination and explicit hidden fields", () => {
  const onSelect = vi.fn(),
    onPage = vi.fn(),
    onEdit = vi.fn();
  const view = (id: string) => (
    <DataTable
      rowKey="id"
      dataSource={[{ id, amount: 0, project: "实验项目", privateValue: "保密" }]}
      mobileSummary={["id", "amount"]}
      refreshing
      columns={[
        {
          key: "selection",
          title: "本页",
          render: (_, row) => <SelectionCheckbox checked={false} aria-label={"选择" + row.id} onChange={onSelect} />,
        },
        { key: "id", dataIndex: "id", title: "表号" },
        { key: "project", dataIndex: "project", title: "项目名称" },
        { key: "amount", dataIndex: "amount", title: "金额", render: (amount) => Number(amount).toFixed(2) },
        { key: "privateValue", dataIndex: "privateValue", title: "隐藏", hidden: true },
        {
          key: "actions",
          title: "操作",
          render: (_, row) => (
            <button type="button" onClick={() => onEdit(row.id)}>
              修改
            </button>
          ),
        },
      ]}
      pagination={{ current: 1, pageSize: 20, total: 21, onChange: onPage }}
    />
  );
  const dom = render(view("S-1"));
  const card = within(screen.getByRole("article"));
  expect(screen.queryByRole("table")).toBeNull();
  expect(card.getByText("0.00")).toBeTruthy();
  fireEvent.click(card.getByRole("checkbox"));
  expect(onSelect).toHaveBeenCalledWith(true);
  expect(screen.queryByText("实验项目")).toBeNull();
  fireEvent.click(card.getByText("详情"));
  expect(card.getByText("实验项目")).toBeTruthy();
  expect(screen.queryByText("保密")).toBeNull();
  fireEvent.click(card.getByText("修改"));
  expect(onEdit).toHaveBeenCalledWith("S-1");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(onPage).toHaveBeenCalledWith(2, 20);
  dom.rerender(view("S-2"));
  expect(screen.queryByText("实验项目")).toBeNull();
});

it("filters only local labels and returns the original option", async () => {
  const options = [
    { value: "r1", label: "实验室甲" },
    { value: "r2", label: "动物房乙" },
  ];
  const onChange = vi.fn();
  render(
    <ResponsiveSelect
      aria-label="选择房间"
      options={options}
      showSearch={{ optionFilterProp: "label" }}
      onChange={onChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "选择房间" }));
  const search = await screen.findByLabelText("搜索选项");
  fireEvent.change(search, { target: { value: "动物房" } });
  expect(screen.queryByText("实验室甲")).toBeNull();
  fireEvent.click(screen.getByText("动物房乙"));
  expect(onChange).toHaveBeenCalledWith("r2", options[1]);
});

it("shares a single native media listener and releases it with the last row", () => {
  const media = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => media),
  );
  function Row() {
    return useMediaQuery("(max-width: 760px)") ? "窄" : "宽";
  }
  const list = render(
    <>
      <Row />
      <Row />
      <Row />
    </>,
  );
  expect(media.addEventListener).toHaveBeenCalledTimes(1);
  list.unmount();
  expect(media.removeEventListener).toHaveBeenCalledTimes(1);
});
