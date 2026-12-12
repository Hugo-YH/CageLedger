import { useListPageSize } from "../../hooks/useListPageSize";
import { Empty as MobileEmpty } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ResponsivePagination } from "../../components/ui/ResponsivePagination";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { formatPersonNames } from "../../../domain/personNames";
import { Empty, Typography, type TableProps } from "antd";
import { useEffect, useMemo, useState } from "react";

import type { PiOverview } from "../../api/dashboardOverview";
import { DataTable, HelpPopover } from "../../components/ui";
import { CellText } from "../../components/ui/CellText";

const cny = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const columns: TableProps<PiOverview>["columns"] = [
  {
    title: "项目负责人",
    dataIndex: "pi",
    key: "pi",
    render: (value: string) => <CellText text={formatPersonNames(value)} />,
    width: "45%",
    ellipsis: { showTitle: false },
  },
  {
    title: "伦理号数量",
    dataIndex: "iacucCount",
    key: "iacucCount",
    width: "20%",
    align: "right",
  },
  {
    title: "饲养费（元）",
    dataIndex: "amount",
    key: "amount",
    width: "35%",
    align: "right",
    render: (amount: number, item: PiOverview) =>
      item.amountState && item.amountState !== "ready" ? (
        <Typography.Text type={item.amountState === "error" ? "warning" : "secondary"}>
          {item.amountState === "error" ? "待核查" : "待核算"}
          {item.amountError && (
            <HelpPopover label={`${formatPersonNames(item.pi)}饲养费核算说明`}>{item.amountError}</HelpPopover>
          )}
        </Typography.Text>
      ) : (
        <Typography.Text className="ant-dashboard-pi-amount" type={amount === 0 ? "secondary" : undefined}>
          {cny.format(amount)}
        </Typography.Text>
      ),
  },
];

export function PiFeeSummary({ items }: { items: PiOverview[] }) {
  const mobile = useIsMobileLayout();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize] = useListPageSize();
  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase("zh-CN");
    return keyword ? items.filter((item) => item.pi.toLocaleLowerCase("zh-CN").includes(keyword)) : items;
  }, [items, search]);
  const pageCount = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const allZero =
    items.length > 0 && items.every((item) => (!item.amountState || item.amountState === "ready") && item.amount === 0);
  const unavailable = items.filter((item) => item.amountState === "pending" || item.amountState === "error").length;

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const NoData = mobile ? MobileEmpty : Empty;
  const pagination = {
    current: currentPage,
    pageSize,
    showSizeChanger: false,
    showTotal: (total: number, [start, end]: [number, number]) => `第 ${start}–${end} 位，共 ${total} 位`,
    total: filteredItems.length,
    onChange: setPage,
  };
  return (
    <section aria-label="负责人饲养费统计" className="ant-dashboard-pi-summary">
      <div className="ant-dashboard-pi-toolbar">
        <div className="ant-dashboard-pi-context">
          <Typography.Text type="secondary">共 {items.length} 位项目负责人</Typography.Text>
          {search.trim() && <Typography.Text>匹配 {filteredItems.length} 位</Typography.Text>}
          {allZero ? <Typography.Text type="secondary">当前统计金额均为 0.00 元</Typography.Text> : null}
          {unavailable ? (
            <Typography.Text type="secondary">{unavailable} 位负责人金额待核算或核查</Typography.Text>
          ) : null}
        </div>
        <ResponsiveSearch
          allowClear
          aria-label="搜索项目负责人"
          className="ant-dashboard-pi-search"
          placeholder="搜索项目负责人"
          value={search}
          onSearch={() => setPage(1)}
          onChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
        />
      </div>
      <DataTable<PiOverview>
        className="ant-dashboard-pi-table"
        columns={columns}
        dataSource={mobile ? filteredItems.slice((currentPage - 1) * pageSize, currentPage * pageSize) : filteredItems}
        locale={{
          emptyText: <NoData description={items.length ? "未找到匹配的项目负责人" : "暂无项目负责人统计"} />,
        }}
        pagination={!mobile && filteredItems.length ? pagination : false}
        rowKey="pi"
        size="small"
        scroll={{ x: "100%" }}
        tableLayout="fixed"
      />
      {mobile && filteredItems.length > 0 && <ResponsivePagination {...pagination} />}
    </section>
  );
}
