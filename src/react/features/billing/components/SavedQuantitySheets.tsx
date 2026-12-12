import { ColumnSettings } from "../../../components/ui/ColumnSettings";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { CellText } from "../../../components/ui/CellText";
import { PageSelection } from "../../../components/ui/PageSelection";
import { ListViewControls } from "../../../components/ui/ListViewControls";
import { useListPresentation } from "../../../components/ui/useListPresentation";
import { ResponsivePagination as Pagination } from "../../../components/ui/ResponsivePagination";
import { SelectionCheckbox } from "../../../components/ui/SelectionCheckbox";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../../domain/personNames";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Space, Tag, Typography, type TableProps } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { memo, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { AssistantTarget } from "../../../../contracts/assistant";
import { iacucExpiryStatus } from "../../../../domain/iacucValidity";
import type { QuantitySheetListItem } from "../../../api/contracts";
import { useIacucExpiry } from "../../../api/iacuc";
import {
  fetchQuantitySheetsForPrint,
  useDeleteQuantitySheet,
  useQuantitySheetDetail,
} from "../../../api/quantitySheets";
import { ActionButton, CommandBar, ModalPresence } from "../../../components/ui";
import { useSelectionScope } from "../../../hooks/useSelectionScope";
import { PageSkeleton } from "../../../components/WorkspaceUi";
import { openQuantitySheetsPrint } from "../../../print/quantitySheets";
import { usePdfExport } from "../hooks/usePdfExport";
import { useSavedQuantityList } from "../hooks/useSavedQuantityList";
import { useQuantitySheetSelection } from "../hooks/useQuantitySheetSelection";
import { SavedQuantitySheetTable } from "./SavedQuantitySheetTable";
import { QuantityColumnTitle } from "./QuantityColumnTitle";
import { QuantityPreviewModal } from "./QuantityPreviewModal";

const EMPTY_SHEETS: QuantitySheetListItem[] = [];
const quantityColumns = [
  { key: "month", label: "月份", width: 72 },
  { key: "pi", label: "负责人", width: 102 },
  { key: "iacuc", label: "IACUC", width: 88 },
  { key: "roomName", label: "房间", width: 108 },
  { key: "lockedForSettlement", label: "状态", width: 80 },
  { key: "manager", label: "登记人员", width: 94 },
  { key: "updatedAt", label: "更新时间", width: 148 },
] as const;

const optionalColumns = { roomName: "房间", manager: "登记人员", updatedAt: "更新时间", projectEndDate: "伦理到期日" };
export const SavedQuantitySheets = memo(function SavedQuantitySheets({
  onEdit,
  navigationAction,
  target,
}: {
  onEdit: (id: string) => void;
  navigationAction?: React.ReactNode;
  target?: AssistantTarget;
}) {
  const { setPage, setPageSize, sort, setSort, filters, setFilters, params, list, data, blocked, loading } =
    useSavedQuantityList();
  const mobile = useIsMobileLayout();
  const presentation = useListPresentation("quantity-saved", optionalColumns, filters, sort, "month");
  const selection = useQuantitySheetSelection();
  const { selected, selectingAll, clear, toggle, toggleAll } = selection;
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  useSelectionScope(JSON.stringify(filters), clear, selected.length > 0 || selectingAll);
  const [viewId, setViewId] = useState("");
  useEffect(() => {
    if (target?.sheetId) setViewId(target.sheetId);
  }, [target]);
  const [deleteId, setDeleteId] = useState("");
  const deleteRequest = useLatestRequest(Boolean(deleteId));
  useEffect(() => deleteRequest.invalidate(), [deleteId, deleteRequest]);
  const feedback = useOperationFeedback();
  const [deleteError, setDeleteError] = useState("");
  const [printPending, setPrintPending] = useState(false);
  const pdfExport = usePdfExport();
  const attachmentExport = usePdfExport();
  const iacucExpiry = useIacucExpiry();
  const detail = useQuantitySheetDetail(viewId);
  const remove = useDeleteQuantitySheet();
  const items = data?.items || EMPTY_SHEETS;
  const pageSelected = items.filter(({ id }) => selectedIds.has(id)).length;
  useLayoutEffect(() => {
    if (blocked || selectingAll || !data || !selected.length) return;
    const complete = data.page.offset === 0 && data.page.total === data.items.length;
    const lostScope =
      selection.allFilteredSelected && (data.page.total !== selected.length || pageSelected !== data.items.length);
    if (lostScope || (complete && pageSelected !== selected.length)) {
      clear();
      feedback.info("统计表范围已变化", "已清空选择，请核对后重新选择。");
    }
  }, [blocked, selectingAll, data, selected.length, clear, feedback, pageSelected, selection.allFilteredSelected]);
  const deleteLocked = items.some((item) => item.id === deleteId && item.lockedForSettlement);
  const total = data?.page.total || 0;
  const allFilteredSelected =
    selectingAll || (total > 0 && total === selectedIds.size && pageSelected === items.length);
  const iacucExpiryByCode = useMemo(
    () =>
      new Map((iacucExpiry.data?.items || []).map((item) => [item.iacuc.trim().toUpperCase(), item.projectEndDate])),
    [iacucExpiry.data?.items],
  );
  const columns = useMemo<TableProps<QuantitySheetListItem>["columns"]>(
    () => [
      {
        key: "selection",
        width: 40,
        title: (
          <SelectionCheckbox
            aria-label="全选当前筛选结果统计表"
            disabled={blocked || selectingAll || !total}
            checked={total > 0 && allFilteredSelected}
            indeterminate={!allFilteredSelected && selectedIds.size > 0}
            onChange={(checked) =>
              void toggleAll(
                params,
                checked,
                total,
                items.map(({ id }) => id),
              )
            }
          />
        ),
        render: (_, item) => (
          <SelectionCheckbox
            aria-label={`选择 ${item.iacuc}`}
            checked={selectedIds.has(item.id)}
            disabled={blocked}
            onChange={(checked) => toggle(item.id, checked)}
          />
        ),
      },
      ...quantityColumns.map(({ key, label, width }) => {
        if (key === "lockedForSettlement") {
          return {
            key,
            title: label,
            width,
            render: (_: unknown, item: QuantitySheetListItem) =>
              item.lockedForSettlement ? (
                <Tag title="该数量统计表已用于结算，不能编辑或删除。">结算锁定</Tag>
              ) : (
                <Typography.Text type="secondary">可编辑</Typography.Text>
              ),
          };
        }
        return {
          key,
          dataIndex: key,
          width,
          title: (
            <QuantityColumnTitle
              column={key}
              label={label}
              params={params}
              values={filters[key] || []}
              onSort={() => {
                setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }));
                setPage(1);
              }}
              onFilter={(values) => {
                setFilters((current) => ({ ...current, [key]: values }));
                setPage(1);
              }}
            />
          ),
          render: (value: string, item: QuantitySheetListItem) => {
            if (key === "updatedAt") return formatTime(item.updatedAt);
            const text = (key === "pi" ? formatPersonNames(value) : value) || "-";
            return mobile ? (
              <span title={text}>{text}</span>
            ) : (
              <CellText text={text} copyable={key !== "month" && text !== "-"} copyLabel="复制完整内容" />
            );
          },
        };
      }),
      {
        key: "projectEndDate",
        title: "伦理到期日",
        width: 160,
        render: (_, item) => {
          const endDate = iacucExpiryByCode.get(item.iacuc.trim().toUpperCase());
          return endDate ? <IacucExpiryTag endDate={endDate} /> : "—";
        },
      },
      {
        key: "actions",
        title: "操作",
        fixed: "right" as const,
        width: 222,
        minWidth: 222,
        align: "right",
        render: (_, item) => {
          const writeDisabled = blocked || item.lockedForSettlement;
          const preview = () => setViewId(item.id);
          const edit = () => onEdit(item.id);
          const confirmDelete = () => {
            setDeleteError("");
            setDeleteId(item.id);
          };
          return (
            <Space aria-label={`${item.iacuc}操作`} className="quantity-saved-row-actions" size={8}>
              <Button color="blue" variant="filled" disabled={blocked} onClick={preview}>
                预览
              </Button>
              <Button type="primary" disabled={writeDisabled} onClick={edit}>
                编辑
              </Button>
              <Button danger disabled={writeDisabled} onClick={confirmDelete}>
                删除
              </Button>
            </Space>
          );
        },
      },
    ],
    [
      allFilteredSelected,
      items,
      mobile,
      filters,
      iacucExpiryByCode,
      blocked,
      onEdit,
      params,
      selectedIds,
      selectingAll,
      setFilters,
      setPage,
      setSort,
      toggle,
      toggleAll,
      total,
    ],
  );

  const showBatch = Boolean(selected.length || printPending || pdfExport.isExporting || attachmentExport.isExporting);
  async function printSelected() {
    setPrintPending(true);
    try {
      const { items: sheets } = await fetchQuantitySheetsForPrint(selected);
      if (!openQuantitySheetsPrint(sheets)) throw new Error("打印窗口被浏览器拦截，请允许本站打开弹出窗口后重试。");
      feedback.info("已打开打印窗口", `共 ${sheets.length} 份数量统计表`);
    } catch (error) {
      feedback.error("准备打印失败", error instanceof Error ? error.message : "无法加载待打印统计表");
    } finally {
      setPrintPending(false);
    }
  }

  async function exportSelected() {
    try {
      await pdfExport.exportPdf({ kind: "quantity_sheet", ids: selected });
    } catch {
      // The shared task host already reports this PDF failure.
    }
  }

  async function downloadSelectedAttachments() {
    if (!selected.length || blocked || selectingAll) return;
    try {
      await attachmentExport.exportPdf({ kind: "quantity_paper_attachments", ids: selected });
    } catch {
      // The shared task host already reports this download failure.
    }
  }

  return (
    <>
      <CommandBar
        className="quantity-saved-toolbar"
        ariaLabel="已保存统计表操作"
        title="已保存数量统计表"
        sticky="selection"
        selection={{
          count: selected.length,
          onClear: clear,
          pending: selectingAll || printPending || pdfExport.isExporting || attachmentExport.isExporting,
        }}
        context={
          <>
            <Tag color="blue">
              {!data
                ? "列表未加载"
                : selectingAll
                  ? `正在选择全部 ${total} 条`
                  : list.isError || list.isPlaceholderData
                    ? `上次结果共 ${total} 条`
                    : `共 ${total} 条`}
            </Tag>
            {total > items.length && (
              <PageSelection
                total={items.length}
                selected={pageSelected}
                all={allFilteredSelected && !selectingAll}
                disabled={blocked || selectingAll}
                onChange={(checked) =>
                  selection.togglePage(
                    items.map(({ id }) => id),
                    checked,
                  )
                }
              />
            )}
          </>
        }
        actions={navigationAction}
        responsiveActions={
          showBatch
            ? [
                {
                  key: "print-quantity-sheets",
                  icon: <ActionIcon name="print" />,
                  label: printPending ? "正在准备打印…" : "打印数量统计表",
                  disabled: !selected.length || blocked || selectingAll || printPending,
                  loading: printPending,
                  onClick: () => void printSelected(),
                },
                {
                  key: "download-quantity-attachments",
                  icon: <ActionIcon name="download" />,
                  label: selected.length > 1 ? "批量下载附件" : "下载附件",
                  disabled: !selected.length || blocked || selectingAll || attachmentExport.isExporting,
                  loading: attachmentExport.isExporting,
                  onClick: () => void downloadSelectedAttachments(),
                },
              ]
            : []
        }
        primaryAction={
          showBatch && (
            <ActionButton
              icon={<ActionIcon name="download" />}
              disabled={!selected.length || blocked || pdfExport.isExporting || selectingAll}
              loading={pdfExport.isExporting}
              tone="primary"
              onClick={() => void exportSelected()}
            >
              {pdfExport.isExporting
                ? exportProgress(pdfExport.job?.completed, pdfExport.job?.total)
                : selected.length > 1
                  ? "批量导出 PDF"
                  : "导出 PDF"}
            </ActionButton>
          )
        }
      />
      <section className="panel quantity-saved-panel">
        {loading ? <PageSkeleton embedded label="已保存数量统计表" variant="table" /> : null}
        {list.isError ? (
          <Alert
            role="alert"
            showIcon
            type="error"
            title={data ? "列表更新失败，当前显示上次成功结果，操作已暂停" : "无法加载数量统计表列表"}
            description={list.error instanceof Error ? list.error.message : "请重试读取列表"}
            action={
              <Button
                disabled={list.isFetching}
                loading={list.isFetching}
                onClick={() => void list.refetch({ cancelRefetch: false })}
              >
                重试
              </Button>
            }
          />
        ) : null}
        {selection.error ? <Alert role="alert" showIcon title={selection.error} type="error" /> : null}
        {data ? (
          <>
            {!mobile && (
              <ListViewControls
                refreshing={list.isFetching}
                filters={filters}
                labels={optionalColumns}
                disabled={blocked || selectingAll}
                onFiltersChange={(next) => {
                  setFilters(next);
                  setPage(1);
                }}
              />
            )}
            <div
              className="table-wrap quantity-saved-list"
              data-ui="data-table"
              role="region"
              tabIndex={0}
              aria-busy={list.isFetching}
              aria-label="已保存数量统计表"
            >
              <SavedQuantitySheetTable
                pageSize={data.page.limit}
                presentation={mobile ? undefined : presentation}
                columns={columns}
                items={items}
                refreshing={list.isFetching}
              />
            </div>
            <Flex align="center" className="quantity-saved-pagination" justify="space-between" wrap>
              <Typography.Text type="secondary">
                {!mobile && items.length > 0
                  ? `第 ${data.page.offset + 1}–${data.page.offset + items.length} 条，`
                  : ""}
                共 {total} 条
                <ColumnSettings view={presentation} />
              </Typography.Text>
              <div className="quantity-saved-pagination-scroll">
                <Pagination
                  current={Math.floor(data.page.offset / data.page.limit) + 1}
                  onChange={(nextPage, nextPageSize) => {
                    if (nextPageSize !== data.page.limit) {
                      setPageSize(nextPageSize);
                      setPage(1);
                      return;
                    }
                    setPage(nextPage);
                  }}
                  pageSize={data.page.limit}
                  pageSizeOptions={[5, 10, 20, 50, 100]}
                  showSizeChanger={{ "aria-label": "每页显示条数" }}
                  total={total}
                />
              </div>
            </Flex>
          </>
        ) : null}
        <ModalPresence>
          {viewId ? (
            <QuantityPreviewModal
              key={viewId}
              sheet={detail.data?.item}
              loading={detail.isPending}
              error={detail.isError ? detail.error.message : ""}
              onRetry={() => void detail.refetch()}
              onClose={() => setViewId("")}
            />
          ) : null}
        </ModalPresence>
        <ModalPresence>
          {deleteId ? (
            <Modal
              key={deleteId}
              footer={
                <Space>
                  <ActionButton onClick={() => setDeleteId("")}>取消</ActionButton>
                  <ActionButton
                    disabled={blocked || deleteLocked || remove.isPending}
                    loading={remove.isPending}
                    tone="destructive"
                    onClick={async () => {
                      if (blocked || deleteLocked || remove.isPending) return;
                      const isCurrent = deleteRequest.begin();
                      setDeleteError("");
                      try {
                        await remove.mutateAsync(deleteId);
                        if (!isCurrent()) return;
                        toggle(deleteId, false);
                        feedback.success("数量统计表已删除");
                        setDeleteId("");
                      } catch (error) {
                        if (isCurrent()) setDeleteError(error instanceof Error ? error.message : "删除失败，请重试。");
                      }
                    }}
                  >
                    确认删除
                  </ActionButton>
                </Space>
              }
              onCancel={() => setDeleteId("")}
              open
              title="删除数量统计表"
            >
              <p>{deleteLocked ? "该数量统计表已用于结算，不能删除。" : "删除后，该统计表将退出结算合表范围。"}</p>
              {deleteError ? <Alert role="alert" type="error" title={deleteError} /> : null}
            </Modal>
          ) : null}
        </ModalPresence>
      </section>
    </>
  );
});

function IacucExpiryTag({ endDate }: { endDate: string }) {
  const { color, label } = iacucExpiryStatus(endDate);
  return <Tag color={color}>{label}</Tag>;
}

function formatTime(value: string) {
  return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "-";
}

function exportProgress(completed = 0, total = 0) {
  return total > 1 ? `正在导出 ${completed}/${total}` : "正在生成…";
}
