import { useWorkspacePageSize } from "../../hooks/useListPageSize";
import { QuarantineList, QuarantineDateRange } from "./QuarantineLayout";
import { CellText } from "../../components/ui/CellText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";
import { CommandBar } from "../../components/ui";
import { useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { ResponsivePagination as Pagination } from "../../components/ui/ResponsivePagination";
import { Alert, Space, Tag } from "antd";
import type { SupplierHistorySummary } from "../../../contracts/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useListPageBounds } from "../../hooks/useListPageBounds";
import { useWorkspaceListScroll, useWorkspaceMemory } from "../../state/workspaceMemory";
import {
  supplierDetailsPath,
  supplierSummaryPath,
  useSupplierHistoryDetails,
  useSupplierHistorySummary,
} from "../../api/quarantine";
import { methodLabels } from "./shared";

const optionalColumns = {
  intakeCount: "到货批次数",
  batchCount: "检疫次数",
  poolCount: "混样数",
  portionCount: "原始份数",
  normal: "无异常",
};
const resultOptions = [
  { value: "confirmed", label: "确认异常" },
  { value: "pending", label: "异常混样待确认" },
  { value: "resolved", label: "异常混样已复检" },
  { value: "normal", label: "抽检无异常" },
  { value: "incomplete", label: "未完成" },
];

function historyKey(row: SupplierHistorySummary) {
  return `${row.supplier}-${row.method}-${row.retest}`;
}

export function SupplierHistoryView({ onOpen }: { onOpen: (batchId: string, testId: string) => void }) {
  const mobile = useIsMobileLayout();
  const [filters, setFilters] = useWorkspaceMemory<Record<string, string>>("supplier-history:filters", {
    dateType: "arrival",
  });
  const [supplier, setSupplier] = useState(filters.supplier || "");
  const [species, setSpecies] = useState(filters.species || "");
  const [page, setPage] = useWorkspaceMemory("supplier-history:page", 1);
  const [pageSize] = useWorkspacePageSize("supplier-history:pageSize");
  // Only the open row keys and their page numbers belong to navigation state.
  const [expanded, setExpanded] = useWorkspaceMemory<Record<string, number>>("supplier-history:expanded", {});
  const query = useSupplierHistorySummary(filters, page, pageSize);
  const retained = useRetainedListData(
    query,
    [...queryKeys.quarantine, supplierSummaryPath(filters, page, pageSize)],
    `supplier-summary:${filters.method || ""}`,
  );
  const set = (key: string, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
    setExpanded({});
  };
  const setDates = (dateFrom: string, dateTo: string) => {
    setFilters((current) => ({ ...current, dateFrom, dateTo }));
    setPage(1);
    setExpanded({});
  };
  useWorkspaceListScroll(
    "supplier-history",
    page,
    setPage,
    retained.blocked || query.isFetching ? undefined : query.data?.page,
    queryKeys.quarantine,
  );
  return (
    <>
      <CommandBar
        title="供应商历史"
        ariaLabel="供应商历史查询"
        context={
          retained.data && (
            <Tag>
              {retained.retained ? "上次结果" : ""}共 {retained.data.page.total} 组
            </Tag>
          )
        }
        filters={
          <div className="quarantine-filter-grid quarantine-history-filters">
            <ResponsiveSearch
              aria-label="查询供应商"
              className="quarantine-search"
              value={supplier}
              onChange={setSupplier}
              placeholder="供应商"
              onSearch={(v) => set("supplier", v)}
              allowClear
            />
            <Select
              aria-label="历史日期类型"
              value={filters.dateType}
              onChange={(v) => set("dateType", v)}
              options={[
                { value: "arrival", label: "到货日期" },
                { value: "test", label: "检测日期" },
              ]}
            />
            <QuarantineDateRange
              label="供应商历史日期"
              from={filters.dateFrom}
              to={filters.dateTo}
              onChange={setDates}
            />
            <ResponsiveSearch
              aria-label="历史动物种类"
              className="quarantine-search"
              value={species}
              onChange={setSpecies}
              placeholder="动物种类"
              onSearch={(v) => set("species", v)}
              allowClear
            />
            <Select
              aria-label="历史检测方法"
              className="quarantine-method-select"
              placeholder="全部方法"
              allowClear
              value={filters.method || undefined}
              options={Object.entries(methodLabels).map(([value, label]) => ({ value, label }))}
              onChange={(v) => set("method", v ?? "")}
            />
            <Select
              aria-label="历史检测结果"
              className="quarantine-method-select"
              placeholder="全部结果"
              allowClear
              value={filters.result || undefined}
              options={resultOptions}
              onChange={(v) => set("result", v ?? "")}
            />
          </div>
        }
      />
      <Alert
        showIcon
        role="note"
        type="info"
        title="各方法分别统计混样数和原始份数，不合计为动物数量。跨供应商混样计入各涉及供应商，明细标注共享混样；初检和复检分别展示。"
      />
      {query.error && (
        <Alert
          showIcon
          type="error"
          title={retained.data ? `${query.error.message}，暂显示上次结果` : query.error.message}
          action={
            <Button icon={<ActionIcon name="refresh" />} onClick={() => void query.refetch()}>
              重试
            </Button>
          }
        />
      )}
      {retained.loading ? (
        <PageSkeleton embedded label="供应商历史" variant="table" />
      ) : retained.data ? (
        <QuarantineList<SupplierHistorySummary>
          listKey="supplier-history"
          label="供应商历史分组"
          optionalColumns={optionalColumns}
          refreshing={query.isFetching}
          applied={{
            supplier: {
              label: "供应商",
              value: filters.supplier,
              clear: () => {
                setSupplier("");
                set("supplier", "");
              },
            },
            species: {
              label: "动物种类",
              value: filters.species,
              clear: () => {
                setSpecies("");
                set("species", "");
              },
            },
            method: {
              label: "检测方法",
              value: Object.entries(methodLabels).find(([key]) => key === filters.method)?.[1],
              clear: () => set("method", ""),
            },
            result: {
              label: "检测结果",
              value: resultOptions.find((option) => option.value === filters.result)?.label,
              clear: () => set("result", ""),
            },
            dates: {
              label: filters.dateType === "test" ? "检测日期" : "到货日期",
              value:
                filters.dateFrom || filters.dateTo
                  ? `${filters.dateFrom || "不限"} 至 ${filters.dateTo || "不限"}`
                  : "",
              clear: () => setDates("", ""),
            },
          }}
          locale={{ emptyText: <EmptyState title="暂无匹配的供应商历史" detail="可调整日期范围或检测条件。" /> }}
          rowKey={historyKey}
          aria-busy={query.isFetching}
          dataSource={retained.data?.items ?? []}
          scroll={{ x: 1100 }}
          pagination={{
            current: retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page,
            pageSize: retained.data?.page.limit || pageSize,
            total: retained.data?.page.total,
            onChange: (next) => {
              setPage(next);
              setExpanded({});
            },
            showSizeChanger: false,
          }}
          columns={[
            {
              title: "供应商",
              dataIndex: "supplier",
              width: 168,
              fixed: mobile ? undefined : "left",
              minWidth: 120,
              render: (value: string) => (mobile ? value : <CellText text={value || "—"} />),
            },
            { title: "方法", key: "method", width: 168, render: (_, r) => methodLabels[r.method] },
            { title: "阶段", key: "stage", width: 80, render: (_, r) => (r.retest ? "复检" : "初检") },
            { title: "到货批次数", dataIndex: "intakeCount", width: 104, align: "right" },
            { title: "检疫次数", dataIndex: "batchCount", width: 96, align: "right" },
            { title: "混样数", dataIndex: "poolCount", width: 80, align: "right" },
            { title: "原始份数", dataIndex: "portionCount", width: 96, align: "right" },
            { title: "确认异常", dataIndex: "confirmed", width: 96, align: "right" },
            { title: "待确认", dataIndex: "pending", width: 80, align: "right" },
            { title: "异常混样已复检", dataIndex: "resolved", width: 136, align: "right" },
            { title: "无异常", dataIndex: "normal", width: 80, align: "right" },
            { title: "未完成", dataIndex: "incomplete", width: 80, align: "right" },
          ]}
          expandable={{
            fixed: !mobile,
            columnWidth: 48,
            expandedRowKeys: Object.keys(expanded),
            onExpandedRowsChange: (keys) =>
              setExpanded((current) =>
                Object.fromEntries(keys.map((key) => [String(key), current[String(key)] ?? 1] as const)),
              ),
            rowExpandable: () => !retained.blocked,
            expandedRowRender: (r) =>
              expanded[historyKey(r)] ? (
                <SupplierDetails
                  key={`${JSON.stringify(filters)}:${r.supplier}:${r.method}:${r.retest}`}
                  filters={filters}
                  group={r}
                  page={expanded[historyKey(r)]}
                  pageSize={pageSize}
                  setPage={(next) => setExpanded((current) => ({ ...current, [historyKey(r)]: next }))}
                  onOpen={onOpen}
                />
              ) : null,
          }}
        />
      ) : null}
    </>
  );
}

function SupplierDetails({
  filters,
  group,
  page,
  pageSize,
  setPage,
  onOpen,
}: {
  filters: Record<string, string>;
  group: SupplierHistorySummary;
  page: number;
  pageSize: number;
  setPage: (page: number) => void;
  onOpen: (batchId: string, testId: string) => void;
}) {
  const query = useSupplierHistoryDetails(filters, group, page, pageSize);
  const retained = useRetainedListData(
    query,
    [...queryKeys.quarantine, supplierDetailsPath(filters, group, page, pageSize)],
    `supplier-details:${JSON.stringify([filters, group.supplier, group.method, group.retest])}`,
  );
  const bounds = query.data?.page;
  useListPageBounds(
    page,
    bounds ? Math.max(1, Math.ceil(bounds.total / bounds.limit)) : 1,
    Boolean(bounds && !retained.blocked && !query.isFetching),
    setPage,
    queryKeys.quarantine,
  );
  if (retained.loading) return <PageSkeleton embedded label="供应商历史明细" variant="detail" />;
  if (query.isError && !retained.data)
    return (
      <Alert type="error" title="明细读取失败" action={<Button onClick={() => void query.refetch()}>重试</Button>} />
    );
  return (
    <Space orientation="vertical">
      {query.isError && (
        <Alert
          type="error"
          title="明细更新失败，暂显示上次结果"
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      <Space wrap>
        {retained.data?.items.map((d) => (
          <span key={d.testId}>
            <Button disabled={retained.blocked} onClick={() => onOpen(d.batchId, d.testId)}>
              {d.batchName} · {d.testDate || "日期未填"}
            </Button>
            {d.sharedPools && <Tag>共享混样</Tag>}
          </span>
        ))}
      </Space>
      <Pagination
        current={retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page}
        pageSize={retained.data?.page.limit || pageSize}
        total={retained.data?.page.total || 0}
        onChange={setPage}
        showSizeChanger={false}
      />
    </Space>
  );
}
