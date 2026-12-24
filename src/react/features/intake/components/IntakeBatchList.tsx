import { ColumnSettings } from "../../../components/ui/ColumnSettings";
import { ResponsivePagination as Pagination } from "../../../components/ui/ResponsivePagination";
import { BarChartOutlined } from "@ant-design/icons";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Card, Flex, Space, Tag, Typography } from "antd";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { IntakeBatchListItem, IntakeBatchStatus, IntakeListParams } from "../../../api/contracts";
import { CommandBar, DataTable } from "../../../components/ui";
import type { ResponsiveAction } from "../../../components/ui/CommandBar";
import { EmptyState } from "../../../components/ui/EmptyState";
import { canConfirmIntakeReceipt, intakeStatusLabel, isDirectSampling } from "../../../../domain/intake";
import { IntakeSummaryExport } from "./IntakeSummaryExport";
import { IntakeStatistics } from "./IntakeStatistics";
import { intakeBatchSummary } from "../intakeBatchSummary";
import { ListViewControls } from "../../../components/ui/ListViewControls";
import { PageSelection } from "../../../components/ui/PageSelection";
import { useListPresentation } from "../../../components/ui/useListPresentation";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { intakeBatchColumns, intakeBatchFields } from "./intakeBatchColumns";
import { ProjectPeopleCopyProvider } from "../../../components/ProjectPeopleCopyButton";

const intakeFilterLabels = Object.fromEntries(intakeBatchFields.map(({ key, label }) => [key, label]));
const optionalColumns = Object.fromEntries(
  intakeBatchFields
    .filter(({ key }) => key !== "intakeDate" && key !== "batchNo" && key !== "quantity")
    .map(({ key, label }) => [key, label]),
);
const mobileSummary = ["batchNo", ...intakeBatchFields.map(({ key }) => key).filter((key) => key !== "batchNo")];

type IntakeBatchListProps = {
  total: number;
  selectedItems: IntakeBatchListItem[];
  items: IntakeBatchListItem[];
  blocked: boolean;
  refreshing: boolean;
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
  onFiltersChange: (filters: Record<string, string[]>) => void;
  onToggleAll: () => void;
  onTogglePage: (items: IntakeBatchListItem[], checked: boolean) => void;
  onToggleItem: (item: IntakeBatchListItem, checked: boolean) => void;
  onSort: (key: string) => void;
  onFilter: (key: string, values: string[]) => void;
  onPrint: (items: IntakeBatchListItem[]) => void;
  onMarkPrinted: (items: IntakeBatchListItem[]) => void;
  onReceive: (items: IntakeBatchListItem[]) => void;
  onReceiptHistory: (item: IntakeBatchListItem) => void;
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
      onFiltersChange: (filters: Record<string, string[]>) => latest.current.onFiltersChange(filters),
      onToggleAll: () => latest.current.onToggleAll(),
      onTogglePage: (items: IntakeBatchListItem[], checked: boolean) => latest.current.onTogglePage(items, checked),
      onToggleItem: (item: IntakeBatchListItem, checked: boolean) => latest.current.onToggleItem(item, checked),
      onSort: (key: string) => latest.current.onSort(key),
      onFilter: (key: string, values: string[]) => latest.current.onFilter(key, values),
      onPrint: (items: IntakeBatchListItem[]) => latest.current.onPrint(items),
      onMarkPrinted: (items: IntakeBatchListItem[]) => latest.current.onMarkPrinted(items),
      onReceive: (items: IntakeBatchListItem[]) => latest.current.onReceive(items),
      onReceiptHistory: (item: IntakeBatchListItem) => latest.current.onReceiptHistory(item),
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
  blocked,
  refreshing,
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
  onFiltersChange,
  onToggleAll,
  onTogglePage,
  onToggleItem,
  onSort,
  onFilter,
  onPrint,
  onMarkPrinted,
  onReceive,
  onReceiptHistory,
  onRevertPrint,
  onEdit,
  onDelete,
  onPage,
  onPageSize,
}: IntakeBatchListProps) {
  const mobile = useIsMobileLayout();
  const wide = useMediaQuery("(min-width: 1440px)");
  const presentation = useListPresentation("intake-batch", optionalColumns, filters, {
    key: params.sortKey,
    dir: params.sortDir,
  });
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [statisticsSnapshot, setStatisticsSnapshot] = useState<IntakeBatchListItem[] | null>(null);
  const selectedIds = useMemo(() => new Set(selectedItems.map((item) => item.id)), [selectedItems]);
  const pageSelected = items.filter((item) => selectedIds.has(item.id)).length;
  const receivable = selectedItems.filter(canConfirmIntakeReceipt).length;
  const prioritizeReceipt = !mobile && receivable > 0 && Boolean(printDisabledReason);
  const revertingItems = selectedItems.filter((item) => item.status === "printed" && !isDirectSampling(item));
  const actionPending = preparingPrint || markingPrinted || markingReceived || revertingPrint;
  const actionBlocked = blocked || actionPending;
  const selectionBlocked = actionBlocked || selectingAll;
  const responsiveActions: ResponsiveAction[] = [
    {
      key: "export-summary",
      label: "导出汇总",
      icon: <ActionIcon name="download" />,
      onClick: () => setSummaryOpen(true),
    },
    selectedItems.length > 0 && {
      key: "statistics",
      label: "统计",
      icon: <BarChartOutlined aria-hidden />,
      disabled: selectionBlocked || !selectedItems.length,
      onClick: () => setStatisticsSnapshot(selectedItems.map(intakeBatchSummary)),
    },
    selectedItems.length > 0 && {
      key: "mark-printed",
      label: "标记已打印",
      icon: <ActionIcon name="print" />,
      disabled:
        selectionBlocked ||
        !selectedItems.some(
          (item) => !isDirectSampling(item) && (item.status === "pending_print" || item.status === "draft"),
        ),
      loading: markingPrinted,
      onClick: () => onMarkPrinted(selectedItems),
    },
    revertingItems.length > 0 && {
      key: "revert-print",
      label: "撤回打印",
      icon: <ActionIcon name="undo" />,
      disabled: selectionBlocked,
      loading: revertingPrint,
      onClick: () => onRevertPrint(revertingItems),
    },
  ].filter((action) => action !== false);
  const columns = intakeBatchColumns({
    wide,
    selectedIds,
    total,
    allFilteredSelected,
    selectionBlocked,
    actionBlocked,
    filters,
    params,
    onToggleAll,
    onToggleItem,
    onSort,
    onFilter,
    onReceiptHistory,
    onEdit,
    onDelete,
  });

  return (
    <ProjectPeopleCopyProvider>
      <CommandBar
        ariaLabel="待接收批次批量操作"
        title="待接收批次列表"
        sticky="selection"
        context={
          <>
            <Tag>
              {blocked ? "上次结果" : ""}共 {total} 条
            </Tag>
            {!mobile && selectedItems.length > 0 && (
              <Typography.Text type="secondary" role="status">
                可接收 {receivable} 个批次
              </Typography.Text>
            )}
            {total > items.length && (
              <PageSelection
                total={items.length}
                selected={pageSelected}
                all={allFilteredSelected && !selectingAll}
                disabled={selectionBlocked}
                onChange={(checked) => onTogglePage(items, checked)}
              />
            )}
          </>
        }
        filters={
          mobile && Object.values(filters).some((values) => values.length) ? (
            <Space size={[4, 4]} wrap aria-label="当前筛选条件">
              {Object.entries(filters)
                .filter(([, values]) => values.length)
                .map(([key, values]) => (
                  <Tag key={key} closable onClose={() => onFilter(key, [])}>
                    {intakeFilterLabels[key] || key}：
                    {values.length > 1 ? `${values.length} 项` : intakeFilterValue(key, values[0])}
                  </Tag>
                ))}
              <Button type="link" size="small" onClick={() => onFiltersChange({})}>
                清空筛选
              </Button>
            </Space>
          ) : undefined
        }
        selection={{
          count: selectedItems.length,
          onClear: onClearSelection,
          pending: selectingAll || actionPending,
          pendingText: selectingAll ? `正在选择全部 ${total} 条` : undefined,
        }}
        responsiveActions={responsiveActions}
        actions={
          selectedItems.length ? (
            <Button
              icon={<ActionIcon name="reserve" />}
              type={prioritizeReceipt ? "primary" : "default"}
              disabled={selectionBlocked || !receivable}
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
              disabled={selectionBlocked || Boolean(printDisabledReason)}
              loading={preparingPrint || markingPrinted}
              type={prioritizeReceipt ? "default" : "primary"}
              onClick={() => onPrint(selectedItems)}
            >
              {preparingPrint ? "正在准备笼卡…" : "打印笼卡"}
            </Button>
          ) : null
        }
      />
      <IntakeSummaryExport open={summaryOpen} onClose={() => setSummaryOpen(false)} />
      <IntakeStatistics snapshot={statisticsSnapshot} onClose={() => setStatisticsSnapshot(null)} />
      <Card className="intake-batch-list-card" classNames={{ body: "intake-list-body" }}>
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
        {selectedItems.some((item) => item.receivedQuantity != null && item.status === "pending_print") && (
          <Typography.Text type="secondary">
            分次接收的批次仅打印剩余只数所需的新码笼卡。请确认已打印本轮新码，再标记已打印。
          </Typography.Text>
        )}
        <div
          aria-busy={refreshing}
          aria-label="待接收批次列表"
          className="intake-table-region"
          role="region"
          tabIndex={0}
        >
          {!mobile && (
            <ListViewControls
              refreshing={refreshing}
              filters={filters}
              labels={intakeFilterLabels}
              valueLabels={Object.fromEntries(
                Object.entries(filters).map(([key, values]) => [
                  key,
                  Object.fromEntries(values.map((value) => [value, intakeFilterValue(key, value)])),
                ]),
              )}
              onFiltersChange={onFiltersChange}
              clearLabel="清空筛选"
            />
          )}
          <DataTable
            presentation={presentation}
            styles={{ header: { cell: { paddingInline: 4 } }, body: { cell: { paddingInline: 4 } } }}
            size={presentation.density}
            refreshing={mobile ? refreshing : undefined}
            rowClassName={(item) => (selectedIds.has(item.id) ? "intake-selected-row" : "")}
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
            mobileSummary={mobileSummary}
            rowKey="id"
          />
        </div>
        <Flex align="center" className="intake-list-pagination" justify="space-between" wrap>
          <Typography.Text type="secondary">
            {items.length > 0 ? `第 ${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + items.length} 条，` : ""}共{" "}
            {total} 条
            <ColumnSettings view={presentation} />
          </Typography.Text>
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

function intakeFilterValue(key: string, value: string) {
  if (key === "status" && value) return intakeStatusLabel(value as IntakeBatchStatus) ?? value;
  const label = value || (key === "intakeDate" ? "待定" : "空白");
  return label.length > 20 ? `${label.slice(0, 20)}…` : label;
}
