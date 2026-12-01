import { formatPersonNames } from "../../../../domain/personNames";
import { BarChartOutlined } from "@ant-design/icons";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { Alert, Button, Card, Checkbox, Flex, Pagination, Space, Tag, Typography, type TableProps } from "antd";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { IntakeBatchListItem, IntakeBatchStatus, IntakeListParams } from "../../../api/contracts";
import { useIntakeFilterOptions } from "../../../api/intake";
import { FilterableColumnTitle } from "../../../components/FilterableTableHeader";
import { CommandBar, DataTable } from "../../../components/ui";
import { EmptyState } from "../../../components/ui/EmptyState";
import {
  intakeStatusLabel,
  intakePurposeLabel,
  isDirectSampling,
  canConfirmIntakeReceipt,
  normalizeIntakeBatchNo,
  normalizeIntakeOrderIdentifiers,
} from "../../../../domain/intake";
import { IntakeSummaryExport } from "./IntakeSummaryExport";
import { IntakeStatistics } from "./IntakeStatistics";
import { intakeBatchSummary } from "../intakeBatchSummary";
import { CellText } from "../../../components/ui/CellText";
import { IntakeStatusTag } from "./IntakeStatusTag";
import { ProjectPeopleCopyButton, ProjectPeopleCopyProvider } from "../../../components/ProjectPeopleCopyButton";

type IntakeBatchListProps = {
  total: number;
  selectedItems: IntakeBatchListItem[];
  items: IntakeBatchListItem[];
  loading: boolean;
  selectingAll: boolean;
  allFilteredSelected: boolean;
  bulkNotice: string;
  bulkNoticeKind: "success" | "error" | "info";
  markingPrinted: boolean;
  preparingPrint?: boolean;
  markingReceived: boolean;
  revertingPrint: boolean;
  printDisabledReason: string;
  page: number;
  pageSize: number;
  params: IntakeListParams;
  filters: Record<string, string[]>;
  onClearSelection: () => void;
  onClearFilters?: () => void;
  onToggleAll: () => void;
  onToggleItem: (item: IntakeBatchListItem, checked: boolean) => void;
  onSort: (key: string) => void;
  onFilter: (key: string, values: string[]) => void;
  onPrint: (items: IntakeBatchListItem[]) => void;
  onMarkPrinted: (items: IntakeBatchListItem[]) => void;
  onReceive: (items: IntakeBatchListItem[]) => void;
  onRevertPrint: (items: IntakeBatchListItem[]) => void;
  onEdit: (item: IntakeBatchListItem) => void;
  onDelete: (item: IntakeBatchListItem) => void;
  onPage: (page: number) => void;
  onPageSize: (pageSize: number) => void;
};

// Callbacks follow the latest committed parent state without invalidating the
// expensive list while an unrelated editor draft changes.
export function IntakeBatchList(props: IntakeBatchListProps) {
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  }, [props]);
  const events = useMemo(
    () => ({
      onClearSelection: () => latest.current.onClearSelection(),
      onClearFilters: () => latest.current.onClearFilters?.(),
      onToggleAll: () => latest.current.onToggleAll(),
      onToggleItem: (item: IntakeBatchListItem, checked: boolean) => latest.current.onToggleItem(item, checked),
      onSort: (key: string) => latest.current.onSort(key),
      onFilter: (key: string, values: string[]) => latest.current.onFilter(key, values),
      onPrint: (items: IntakeBatchListItem[]) => latest.current.onPrint(items),
      onMarkPrinted: (items: IntakeBatchListItem[]) => latest.current.onMarkPrinted(items),
      onReceive: (items: IntakeBatchListItem[]) => latest.current.onReceive(items),
      onRevertPrint: (items: IntakeBatchListItem[]) => latest.current.onRevertPrint(items),
      onEdit: (item: IntakeBatchListItem) => latest.current.onEdit(item),
      onDelete: (item: IntakeBatchListItem) => latest.current.onDelete(item),
      onPage: (page: number) => latest.current.onPage(page),
      onPageSize: (pageSize: number) => latest.current.onPageSize(pageSize),
    }),
    [],
  );
  return <MemoizedIntakeBatchList {...props} {...events} />;
}

const MemoizedIntakeBatchList = memo(function MemoizedIntakeBatchList({
  total,
  selectedItems,
  items,
  loading,
  selectingAll,
  allFilteredSelected,
  bulkNotice,
  bulkNoticeKind,
  markingPrinted,
  preparingPrint = false,
  markingReceived,
  revertingPrint,
  printDisabledReason,
  page,
  pageSize,
  params,
  filters,
  onClearSelection,
  onClearFilters,
  onToggleAll,
  onToggleItem,
  onSort,
  onFilter,
  onPrint,
  onMarkPrinted,
  onReceive,
  onRevertPrint,
  onEdit,
  onDelete,
  onPage,
  onPageSize,
}: IntakeBatchListProps) {
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [statisticsSnapshot, setStatisticsSnapshot] = useState<IntakeBatchListItem[] | null>(null);
  const selectedIds = useMemo(() => new Set(selectedItems.map((item) => item.id)), [selectedItems]);
  const revertingItems = selectedItems.filter((item) => item.status === "printed" && !isDirectSampling(item));
  const actionPending = preparingPrint || markingPrinted || markingReceived || revertingPrint;
  const columns: TableProps<IntakeBatchListItem>["columns"] = [
    {
      key: "selection",
      width: 44,
      fixed: "left",
      title: (
        <Checkbox
          aria-label="全选筛选结果"
          checked={total > 0 && allFilteredSelected}
          disabled={loading || selectingAll || !total}
          onChange={onToggleAll}
        />
      ),
      render: (_, item) => (
        <Checkbox
          aria-label={`选择 ${item.batchNo}`}
          checked={selectedIds.has(item.id)}
          disabled={loading}
          onChange={(event) => onToggleItem(item, event.target.checked)}
        />
      ),
    },
    ...(
      [
        { key: "intakeDate", label: "接收日期", width: 108 },
        { key: "status", label: "状态", width: 82 },
        { key: "intakePurpose", label: "接收用途", width: 100 },
        { key: "purchaseOrderNo", label: "采购单号", width: 168 },
        { key: "batchNo", label: "批次号", width: 260 },
        { key: "supplier", label: "购买单位", width: 128 },
        { key: "pi", label: "项目负责人", width: 110 },
        { key: "owner", label: "实验负责人", width: 110 },
        { key: "strainStandard", label: "品系", width: 160 },
        { key: "quantity", label: "数量", width: 64 },
        { key: "roomName", label: "房间", width: 64 },
        { key: "cardCount", label: "笼卡", width: 94 },
      ] as const
    ).map(({ key, label, width }) => ({
      key,
      dataIndex: key === "cardCount" ? "finalCardCount" : key,
      width,
      align: key === "quantity" || key === "cardCount" ? ("right" as const) : undefined,
      title:
        key === "strainStandard" ? (
          label
        ) : (
          <IntakeColumnTitle
            column={key}
            label={label}
            params={params}
            values={filters[key] || []}
            onFilter={(values) => onFilter(key, values)}
            onSort={() => onSort(key)}
          />
        ),
      render: (_: unknown, item: IntakeBatchListItem) => {
        if (key === "status") return <IntakeStatusTag status={item.status} />;
        if (key === "intakePurpose")
          return (
            <Tag color={isDirectSampling(item) ? "blue" : undefined}>{intakePurposeLabel(item.intakePurpose)}</Tag>
          );
        if (key === "cardCount") return isDirectSampling(item) ? "无需笼卡" : item.finalCardCount;
        const value =
          key === "strainStandard"
            ? item.strainStandard || item.strainRaw
            : key === "purchaseOrderNo"
              ? normalizeIntakeOrderIdentifiers(item).purchaseOrderNo
              : item[key];
        const text =
          value == null || value === ""
            ? key === "intakeDate"
              ? "待定"
              : "-"
            : key === "batchNo"
              ? normalizeIntakeBatchNo(value)
              : key === "pi" || key === "owner"
                ? formatPersonNames(String(value))
                : String(value);
        if (key === "owner") {
          return <ProjectPeopleCopyButton item={item} disabled={loading} />;
        }
        return (
          <CellText
            text={text}
            copyable={text !== "-" && ["batchNo", "purchaseOrderNo", "orderNo", "iacuc"].includes(key)}
          />
        );
      },
    })),
    {
      key: "actions",
      title: "操作",
      width: 148,
      align: "right",
      fixed: "right",
      render: (_, item) => (
        <Space className="table-actions" size={4}>
          <Button disabled={loading} onClick={() => onEdit(item)}>
            编辑
          </Button>
          <Button danger disabled={loading} onClick={() => onDelete(item)}>
            删除
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <ProjectPeopleCopyProvider>
      <CommandBar
        ariaLabel="待接收批次批量操作"
        title="待接收批次列表"
        sticky="selection"
        context={
          <Typography.Text type="secondary">
            {selectingAll ? `正在选择全部 ${total} 条` : `共 ${total} 条`}
          </Typography.Text>
        }
        filters={
          Object.values(filters).some((values) => values.length) ? (
            <Space size={[4, 4]} wrap aria-label="当前筛选条件">
              {Object.entries(filters)
                .filter(([, values]) => values.length)
                .map(([key, values]) => (
                  <Tag key={key} closable onClose={() => onFilter(key, [])}>
                    {intakeFilterLabel(key)}：
                    {values.length > 1 ? `${values.length} 项` : intakeFilterValue(key, values[0])}
                  </Tag>
                ))}
              {onClearFilters ? (
                <Button type="link" size="small" onClick={onClearFilters}>
                  清空筛选
                </Button>
              ) : null}
            </Space>
          ) : undefined
        }
        selection={{
          count: selectedItems.length,
          onClear: onClearSelection,
          pending: selectingAll || actionPending,
        }}
        responsiveActions={[
          {
            key: "export-summary",
            label: "导出汇总",
            icon: <ActionIcon name="download" />,
            onClick: () => setSummaryOpen(true),
          },
          {
            key: "statistics",
            label: "统计",
            icon: <BarChartOutlined aria-hidden />,
            disabled: loading || selectingAll || actionPending || !selectedItems.length,
            onClick: () => setStatisticsSnapshot(selectedItems.map(intakeBatchSummary)),
          },
          ...(selectedItems.length
            ? [
                {
                  key: "mark-printed",
                  label: "标记已打印",
                  icon: <ActionIcon name="print" />,
                  disabled:
                    loading ||
                    actionPending ||
                    !selectedItems.some(
                      (item) => !isDirectSampling(item) && (item.status === "pending_print" || item.status === "draft"),
                    ),
                  loading: markingPrinted,
                  onClick: () => onMarkPrinted(selectedItems),
                },
              ]
            : []),
          ...(revertingItems.length
            ? [
                {
                  key: "revert-print",
                  label: "撤回打印",
                  icon: <ActionIcon name="undo" />,
                  disabled: loading || selectingAll || actionPending,
                  loading: revertingPrint,
                  onClick: () => onRevertPrint(revertingItems),
                },
              ]
            : []),
        ]}
        actions={
          selectedItems.length ? (
            <Button
              icon={<ActionIcon name="reserve" />}
              disabled={loading || actionPending || !selectedItems.some(canConfirmIntakeReceipt)}
              loading={markingReceived}
              onClick={() => onReceive(selectedItems)}
            >
              标记已接收
            </Button>
          ) : null
        }
        primaryAction={
          selectedItems.length ? (
            <Button
              icon={<ActionIcon name="print" />}
              aria-describedby={printDisabledReason ? "intake-print-disabled-reason" : undefined}
              disabled={loading || selectingAll || actionPending || Boolean(printDisabledReason)}
              loading={preparingPrint || markingPrinted}
              type="primary"
              onClick={() => onPrint(selectedItems)}
            >
              {preparingPrint ? "正在准备笼卡…" : "打印笼卡"}
            </Button>
          ) : null
        }
      />
      <IntakeSummaryExport open={summaryOpen} onClose={() => setSummaryOpen(false)} />
      <IntakeStatistics snapshot={statisticsSnapshot} onClose={() => setStatisticsSnapshot(null)} />
      <Card className="intake-batch-list-card">
        {bulkNotice ? (
          <Alert
            className="intake-bulk-feedback"
            role={bulkNoticeKind === "error" ? "alert" : "status"}
            showIcon
            title={bulkNotice}
            type={bulkNoticeKind}
          />
        ) : null}
        {selectedItems.length && printDisabledReason ? (
          <Typography.Text id="intake-print-disabled-reason" type="secondary">
            {printDisabledReason}
          </Typography.Text>
        ) : null}
        <div aria-busy={loading} aria-label="待接收批次列表" className="ant-table-region" role="region" tabIndex={0}>
          <DataTable
            refreshing={loading}
            className="intake-batch-table"
            columns={columns}
            dataSource={items}
            locale={{
              emptyText: (
                <EmptyState title="暂无匹配的批次" detail="可调整列筛选，或在「预约消息识别」中录入并保存批次。" />
              ),
            }}
            pagination={false}
            resizeKey="intake-batch"
            rowKey="id"
            scroll={{ x: 998 }}
          />
        </div>
        <Flex align="center" className="intake-list-pagination" justify="space-between" wrap>
          <Typography.Text type="secondary">共 {total} 条</Typography.Text>
          <div className="intake-pagination-scroll">
            <Pagination
              current={page}
              pageSize={pageSize}
              pageSizeOptions={[5, 10, 20, 50, 100]}
              showSizeChanger={{ "aria-label": "每页显示条数" }}
              total={total}
              onChange={(nextPage, nextSize) => {
                if (nextSize !== pageSize) {
                  onPageSize(nextSize);
                  return;
                }
                onPage(nextPage);
              }}
            />
          </div>
        </Flex>
      </Card>
    </ProjectPeopleCopyProvider>
  );
});

function normalizeBatchNumberSearch(text: string) {
  return text.replace(/（/g, "(").replace(/）/g, ")");
}

function IntakeColumnTitle({
  column,
  label,
  params,
  values,
  onSort,
  onFilter,
}: {
  column: string;
  label: string;
  params: IntakeListParams;
  values: string[];
  onSort: () => void;
  onFilter: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = useIntakeFilterOptions(params, column, open);
  const displayOptions = (options.data?.items || []).map((option) => ({
    ...option,
    label:
      column === "status"
        ? (intakeStatusLabel(option.value as IntakeBatchStatus) ?? option.label)
        : column === "intakePurpose"
          ? intakePurposeLabel(option.value)
          : column === "batchNo"
            ? normalizeIntakeBatchNo(option.label)
            : column === "purchaseOrderNo"
              ? normalizeIntakeOrderIdentifiers({ purchaseOrderNo: option.label }).purchaseOrderNo
              : column === "intakeDate" && !option.value
                ? "待定"
                : option.label,
  }));

  return (
    <FilterableColumnTitle
      label={label}
      dateHierarchy={column === "intakeDate" ? "day" : undefined}
      normalizeSearchText={column === "batchNo" ? normalizeBatchNumberSearch : undefined}
      loading={options.isFetching}
      error={options.isError ? "无法读取筛选选项，请重试" : undefined}
      onRetry={() => void options.refetch()}
      options={displayOptions}
      values={values}
      onFilter={onFilter}
      onOpenChange={setOpen}
      onSort={onSort}
    />
  );
}

function intakeFilterLabel(key: string) {
  const labels: Record<string, string> = {
    status: "状态",
    intakePurpose: "接收用途",
    batchNo: "批次编号",
    purchaseOrderNo: "采购单号",
    orderNo: "订单编号",
    supplier: "供应商",
    roomName: "房间",
    pi: "项目负责人",
    owner: "实验负责人",
    iacuc: "IACUC",
    intakeDate: "接收日期",
    quantity: "数量",
    cardCount: "笼卡张数",
    strainStandard: "品系",
    printedAt: "打印时间",
    receivedAt: "接收时间",
    createdAt: "创建时间",
  };
  return labels[key] || key;
}

function intakeFilterValue(key: string, value: string) {
  const label =
    key === "status"
      ? intakeStatusLabel(value as IntakeBatchStatus)
      : key === "intakePurpose"
        ? intakePurposeLabel(value)
        : value || "空白";
  return label.length > 20 ? `${label.slice(0, 20)}…` : label;
}
