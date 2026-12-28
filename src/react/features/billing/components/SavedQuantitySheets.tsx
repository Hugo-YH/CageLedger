import { ColumnSettings } from "../../../components/ui/ColumnSettings";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { PageSelection } from "../../../components/ui/PageSelection";
import { ListViewControls } from "../../../components/ui/ListViewControls";
import { useListPresentation } from "../../../components/ui/useListPresentation";
import { ResponsivePagination as Pagination } from "../../../components/ui/ResponsivePagination";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Flex, Space, Tag, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { AssistantTarget } from "../../../../contracts/assistant";
import type { QuantitySheetListItem } from "../../../api/contracts";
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
import { optionalColumns, quantityFilterLabels, useSavedQuantityColumns } from "../hooks/useSavedQuantityColumns";
import { useSavedQuantityList } from "../hooks/useSavedQuantityList";
import { useQuantitySheetSelection } from "../hooks/useQuantitySheetSelection";
import { SavedQuantitySheetTable } from "./SavedQuantitySheetTable";
import { QuantityPreviewModal } from "./QuantityPreviewModal";

const EMPTY_SHEETS: QuantitySheetListItem[] = [];

export const SavedQuantitySheets = memo(function SavedQuantitySheets({
  onEdit,
  navigationAction,
  target,
}: {
  onEdit: (id: string) => void;
  navigationAction?: React.ReactNode;
  target?: AssistantTarget;
}) {
  const listState = useSavedQuantityList();
  const { setPage, setPageSize, sort, filters, setFilters, list, data, blocked, loading } = listState;
  const mobile = useIsMobileLayout();
  const presentation = useListPresentation("quantity-saved", optionalColumns, filters, sort, "month");
  const selection = useQuantitySheetSelection();
  const { selected, selectingAll, clear, toggle } = selection;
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
  const confirmDelete = useCallback((id: string) => {
    setDeleteError("");
    setDeleteId(id);
  }, []);
  const columns = useSavedQuantityColumns({
    listState,
    selection,
    items,
    selectedIds,
    allFilteredSelected,
    mobile,
    onEdit,
    onPreview: setViewId,
    onDelete: confirmDelete,
  });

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
                labels={quantityFilterLabels}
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
              inferredCages={detail.data?.inferredCages}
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

function exportProgress(completed = 0, total = 0) {
  return total > 1 ? `正在导出 ${completed}/${total}` : "正在生成…";
}
