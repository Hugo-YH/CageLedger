import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useTaskFeedback } from "../../../components/TaskFeedbackContext";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { useListPageBounds } from "../../../hooks/useListPageBounds";
import { queryKeys } from "../../../api/queryKeys";
import { BatchFailureDetails } from "../../../components/BatchFailureDetails";
import { useWorkspaceMemory, useWorkspaceScroll } from "../../../state/workspaceMemory";
import { useListPresentation } from "../../../components/ui/useListPresentation";
import { PageSelection } from "../../../components/ui/PageSelection";
import { ListViewControls } from "../../../components/ui/ListViewControls";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Empty, Space, Typography } from "antd";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { settlementCandidateScope } from "../../../../domain/settlementCandidateScope";
import type { SessionUser, SettlementCandidate, SettlementCandidateListParams } from "../../../api/contracts";
import { exportSettlementXlsx, useSettlementCandidates } from "../../../api/settlements";
import { useSettlementBatch } from "../../../api/useSettlementBatch";
import { useSelectionScope } from "../../../hooks/useSelectionScope";
import { useRetainedListData } from "../../../hooks/useRetainedListData";
import { PageSkeleton, Pager } from "../../../components/WorkspaceUi";
import { usePdfExport } from "../hooks/usePdfExport";
import { useSettlementSelection } from "../hooks/useSettlementSelection";
import { sameSettlementCandidate, useSettlementSelectionCheck } from "../hooks/useSettlementSelectionCheck";
import { BatchStartConfirmModal } from "./BatchStartConfirmModal";
import { BatchWithdrawConfirmModal } from "./BatchWithdrawConfirmModal";
import { SettlementBatchToolbar } from "./SettlementBatchToolbar";
import { SettlementCandidateTable } from "./SettlementCandidateTable";
import { SettlementPreviewProvider } from "./SettlementPreviewProvider";
import { canWithdrawCandidate } from "./settlementPreviewContext";

const optionalColumns = { iacuc: "IACUC", manager: "登记人员" };
export function SettlementCandidateList({
  source,
  user,
  navigationAction,
}: {
  source: "quantity_sheet" | "cage_map";
  user: SessionUser;
  navigationAction?: React.ReactNode;
}) {
  const [page, setPage] = useWorkspaceMemory("settlement:page", 1);
  const [pageSize, setPageSize] = useWorkspaceMemory("settlement:pageSize", 10);
  const [sort, setSort] = useWorkspaceMemory<{
    key: SettlementCandidateListParams["sortKey"];
    dir: "asc" | "desc";
  }>("settlement:sort", { key: "month", dir: "desc" });
  const [filters, setFilters] = useWorkspaceMemory<Record<string, string[]>>("settlement:filters", {});
  const presentation = useListPresentation("settlement", optionalColumns, filters, sort);
  const { density, setDensity } = presentation;
  const scopeRef = useRef(JSON.stringify(filters));
  useEffect(() => {
    scopeRef.current = JSON.stringify(filters);
  }, [filters]);
  const selection = useSettlementSelection();
  const { selectedCandidates, selectingAll, selectedScope, clear } = selection;
  const attachmentCandidates = useMemo(
    () => selectedCandidates.filter((candidate) => candidate.feeType === "feeding"),
    [selectedCandidates],
  );
  const [batchFailures, setBatchFailures] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const feedback = useOperationFeedback();
  const tasks = useTaskFeedback();
  const taskId = useRef<string | null>(null);
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchWithdrawOpen, setBatchWithdrawOpen] = useState(false);
  const [batchAction, setBatchAction] = useState<"start" | "withdraw" | null>(null);
  const batchActionRef = useRef<"start" | "withdraw" | null>(null);
  const batch = useSettlementBatch();
  const batchStarting = batchAction === "start";
  const batchWithdrawing = batchAction === "withdraw";
  const [xlsxExporting, setXlsxExporting] = useState(false);
  const pdfExport = usePdfExport();
  const attachmentExport = usePdfExport();
  const exportingXlsx = useRef(false);

  useSelectionScope(
    JSON.stringify({ source, filters }),
    () => {
      selection.clear();
      if (!batchActionRef.current) {
        setBatchConfirmOpen(false);
        setBatchWithdrawOpen(false);
      }
    },
    selectedCandidates.length > 0 || selectingAll,
  );

  useEffect(() => {
    if (taskId.current && batch.total > 0)
      tasks.update(taskId.current, {
        detail: `已处理 ${batch.completed}/${batch.total} 项`,
        progress: batch.total ? Math.round((batch.completed / batch.total) * 100) : 0,
      });
  }, [batch.completed, batch.total, tasks]);

  const params = useMemo<SettlementCandidateListParams>(
    () => ({
      limit: pageSize,
      offset: (page - 1) * pageSize,
      sortKey: sort.key,
      sortDir: sort.dir,
      columnFilters: filters,
    }),
    [pageSize, page, sort, filters],
  );
  const list = useSettlementCandidates(params, source === "quantity_sheet");
  const {
    data,
    blocked: retainedBlocked,
    loading,
  } = useRetainedListData(list, queryKeys.settlementCandidates({ ...params }), `settlement:${source}`);
  const blocked = retainedBlocked || list.isFetching;
  useWorkspaceScroll("billing-settlement", !list.isPending && !list.isError);
  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const eligible = items.filter((item) => item.totalAmount != null);
  const selectedIds = useMemo(() => new Set(selectedCandidates.map((item) => item.id)), [selectedCandidates]);
  const selectedOnPage = eligible.filter((item) => selectedIds.has(item.id)).length;
  const total = data?.page.total || 0;
  const { checking, run: withCheckedSelection } = useSettlementSelectionCheck({
    params,
    total,
    selected: selectedCandidates,
    scope: selectedScope,
    offPage: selectedOnPage !== selectedCandidates.length,
    blocked: blocked || selectingAll || batch.isPending || source !== "quantity_sheet",
    onChanged() {
      clear();
      setBatchConfirmOpen(false);
      setBatchWithdrawOpen(false);
      setBatchFailures([]);
      setNotice("跨页勾选的结算范围或内容已变化，未执行操作。请核对后重新选择。");
      void list.refetch();
    },
    onFailure() {
      feedback.error("无法核对跨页结算项", "本次操作未执行，已保留勾选，请稍后重试。");
    },
  });
  const commandsBlocked = blocked || batch.isPending || checking;
  const allFilteredSelected =
    selectingAll ||
    (total > 0 &&
      selectedIds.size > 0 &&
      selectedOnPage === eligible.length &&
      (selection.allFilteredSelected ||
        selectedIds.size === total ||
        (items.length === total && selectedIds.size === eligible.length)));
  const { removeCompleted } = selection;
  useLayoutEffect(() => {
    if (blocked || !data || !selectedCandidates.length || selectingAll || batchAction) return;
    if (
      selectedScope &&
      (selectedScope.size !== data.page.total ||
        data.items.some(
          (item) => !selectedScope.has(item.id) || selectedIds.has(item.id) !== (item.totalAmount != null),
        ))
    ) {
      clear();
      setBatchConfirmOpen(false);
      setBatchWithdrawOpen(false);
      setNotice("筛选范围或可结算项已变化，已取消全选。请核对后重新选择。");
      return;
    }
    const latest = new Map(data.items.map((item) => [item.id, item]));
    const changed = selectedCandidates.filter((item) => {
      const row = latest.get(item.id);
      if (!row) return data.page.offset === 0 && data.items.length === data.page.total;
      return !sameSettlementCandidate(item, row);
    });
    if (changed.length) {
      removeCompleted(new Set(changed.map((item) => item.id)));
      setBatchConfirmOpen(false);
      setBatchWithdrawOpen(false);
      setNotice(`${changed.length} 项结算内容或状态已变化，已取消这些勾选。请核对后重新选择。`);
    }
  }, [
    batchAction,
    blocked,
    data,
    clear,
    selectedScope,
    selectedIds,
    removeCompleted,
    selectedCandidates,
    selectingAll,
  ]);
  const pages = Math.max(Math.ceil(total / (data?.page.limit || pageSize)), 1);

  useListPageBounds(
    page,
    pages,
    !list.isPending && !list.isError && !list.isPlaceholderData && !list.isFetching,
    setPage,
    queryKeys.settlementCandidatesRoot,
  );

  const onFilter = useCallback(
    (column: string, values: string[]) => {
      setFilters((current) => ({ ...current, [column]: values }));
      setPage(1);
    },
    [setFilters, setPage],
  );
  const onSort = useCallback(
    (column: NonNullable<SettlementCandidateListParams["sortKey"]>) => {
      setSort((current) => ({ key: column, dir: current.key === column && current.dir === "asc" ? "desc" : "asc" }));
      setPage(1);
    },
    [setSort, setPage],
  );
  const { toggleAll } = selection;
  const onToggleAll = useCallback(() => {
    if (!blocked)
      void toggleAll(
        params,
        !allFilteredSelected,
        total,
        items.map(({ id }) => id),
      );
  }, [blocked, toggleAll, params, allFilteredSelected, total, items]);
  const canWithdraw = (candidate: SettlementCandidate) => canWithdrawCandidate(candidate, user);

  async function exportCandidates(candidates: SettlementCandidate[]) {
    if (blocked) return;
    setNotice("");
    try {
      await pdfExport.exportPdf({
        kind: "billing_statement",
        items: candidates.map((candidate) => settlementCandidateScope(candidate, source)),
      });
    } catch {
      // PDF task feedback owns the final result.
    }
  }

  async function exportCandidatesXlsx(candidates: SettlementCandidate[]) {
    if (blocked || exportingXlsx.current) return;
    exportingXlsx.current = true;
    setXlsxExporting(true);
    setNotice("");
    try {
      const filename = await exportSettlementXlsx(
        candidates.map((candidate) => settlementCandidateScope(candidate, source)),
      );
      feedback.success("结算 Excel 已生成", `${filename} 已开始下载。`);
    } catch (error) {
      feedback.error("结算 Excel 导出失败", error instanceof Error ? error.message : "请稍后重试");
    } finally {
      exportingXlsx.current = false;
      setXlsxExporting(false);
    }
  }

  async function downloadSelectedAttachments() {
    if (blocked || batchActionRef.current || selectingAll || !attachmentCandidates.length) return;
    if (attachmentCandidates.length !== selectedCandidates.length) {
      void feedback.message.info(`本次仅下载 ${attachmentCandidates.length} 项饲养费结算附件。`);
    }
    try {
      await attachmentExport.exportPdf({
        kind: "settlement_paper_attachments",
        items: attachmentCandidates.map((candidate) => settlementCandidateScope(candidate, source)),
      });
    } catch {
      // The shared task host already reports this download failure.
    }
  }

  async function runSelectedBatch(action: "start" | "withdraw", note?: string) {
    if (blocked || batchActionRef.current) return;
    const candidates = selectedCandidates.filter((candidate) =>
      action === "start"
        ? candidate.totalAmount != null &&
          (!candidate.hasWorkflow || candidate.workflowStatus === "statement_generated")
        : canWithdraw(candidate),
    );
    if (!candidates.length) return;
    const submittedScope = scopeRef.current;
    batchActionRef.current = action;
    setBatchAction(action);
    setBatchFailures([]);
    setNotice("");
    const verb = action === "start" ? "发起" : "撤回";
    const id = tasks.start({ title: `正在批量${verb}结算流程`, detail: `共 ${candidates.length} 项`, progress: 0 });
    taskId.current = id;
    try {
      const result = await batch.run(
        candidates.map((candidate) => ({ candidate, action, source: candidate.sourceType || source, note })),
      );
      selection.removeCompleted(new Set(result.completed.map((item) => item.candidate.id)));
      const failures = result.failures.map(({ item, message }) => `${item.candidate.pi}（${message}）`);
      const summary = `已${verb} ${result.completed.length} 个结算流程${failures.length ? `；${failures.length} 个未完成` : ""}。`;
      if (failures.length) {
        tasks.partial(id, summary, `批量${verb}部分完成`);
        setNotice(
          submittedScope === scopeRef.current
            ? "失败项仍保留选择，请核对后重试。"
            : "筛选已改变，请在原范围核对失败项。",
        );
      } else {
        tasks.complete(id, summary, `结算流程已批量${verb}`);
      }
      setBatchFailures(failures);
    } catch (error) {
      tasks.fail(id, "请刷新列表核对已处理结果，再决定是否重试。", "批量结果未能同步");
      setNotice(error instanceof Error ? error.message : "同步失败");
    } finally {
      taskId.current = null;
      batchActionRef.current = null;
      setBatchAction(null);
      setBatchConfirmOpen(false);
      setBatchWithdrawOpen(false);
    }
  }

  if (source === "cage_map") {
    return (
      <Empty
        className="settlement-candidate-empty"
        description={
          <Space orientation="vertical" size={4}>
            <Typography.Text strong>动态笼位图结算正在调试</Typography.Text>
            <Typography.Text type="secondary">请切换到“录入数量统计表”查看结算管理候选列表。</Typography.Text>
          </Space>
        }
        image={Empty.PRESENTED_IMAGE_SIMPLE}
      />
    );
  }

  const allSelectedNonInitiative =
    selectedCandidates.length > 0 &&
    selectedCandidates.every((item) => item.hasWorkflow && item.workflowStatus !== "statement_generated");
  const withdrawableSelected = selectedCandidates.filter(canWithdraw);
  return (
    <SettlementPreviewProvider
      source={source}
      user={user}
      exportPdf={pdfExport.exportPdf}
      pdfExporting={pdfExport.isExporting}
    >
      {list.isError ? (
        <Alert
          role="alert"
          type="error"
          showIcon
          title={`结算列表加载失败：${list.error.message}`}
          description={data ? "暂显示上次成功结果，重试成功后继续操作。" : undefined}
          action={
            <Button icon={<ActionIcon name="refresh" />} loading={list.isFetching} onClick={() => void list.refetch()}>
              重试
            </Button>
          }
        />
      ) : null}
      {selection.error ? <Alert role="alert" type="error" showIcon title={selection.error} /> : null}
      {notice ? (
        <Alert
          title="批量操作待核对"
          description={
            <>
              {notice}
              <BatchFailureDetails key={batchFailures.join("|")} failures={batchFailures} />
            </>
          }
          role="alert"
          showIcon
          type="warning"
        />
      ) : null}
      <SettlementBatchToolbar
        navigationAction={navigationAction}
        filters={
          <ListViewControls
            presentation={presentation}
            refreshing={Boolean(data) && list.isFetching}
            labels={{ feeType: "费用类型" }}
            valueLabels={{ feeType: { feeding: "饲养费", technical_service: "技术服务费" } }}
            scope={
              <PageSelection
                total={eligible.length}
                selected={selectedOnPage}
                all={allFilteredSelected && !selectingAll}
                disabled={commandsBlocked || selectingAll}
                onChange={(checked) => selection.togglePage(eligible, checked)}
              />
            }
            filters={filters}
            onFiltersChange={(next) => {
              setFilters(next);
              setPage(1);
            }}
            density={density}
            onDensity={setDensity}
            disabled={batch.isPending || checking}
          />
        }
        allSelectedNonInitiative={allSelectedNonInitiative}
        disabled={commandsBlocked}
        checking={checking}
        batchStarting={batchStarting}
        batchWithdrawing={batchWithdrawing}
        pdfExporting={pdfExport.isExporting}
        attachmentsDownloading={attachmentExport.isExporting}
        attachmentCandidateCount={attachmentCandidates.length}
        selectedCandidates={selectedCandidates}
        selectingAll={selectingAll}
        onClearSelection={selection.clear}
        withdrawableCount={withdrawableSelected.length}
        xlsxExporting={xlsxExporting}
        onExportPdf={() => void withCheckedSelection(() => exportCandidates(selectedCandidates))}
        onExportXlsx={() => void withCheckedSelection(() => exportCandidatesXlsx(selectedCandidates))}
        onDownloadAttachments={() => void withCheckedSelection(downloadSelectedAttachments)}
        onInitiate={() => setBatchConfirmOpen(true)}
        onWithdraw={() => setBatchWithdrawOpen(true)}
      />
      {data ? (
        <SettlementCandidateTable
          presentation={presentation}
          items={items}
          refreshing={list.isFetching}
          density={density}
          allFilteredSelected={allFilteredSelected}
          filters={filters}
          params={params}
          selectedCandidates={selectedCandidates}
          selectingAll={selectingAll}
          disabled={commandsBlocked}
          total={total}
          onFilter={onFilter}
          onSort={onSort}
          onToggle={selection.toggle}
          onToggleAll={onToggleAll}
        />
      ) : loading ? (
        <PageSkeleton embedded label="结算管理" variant="table" />
      ) : null}
      {data ? (
        <Pager
          itemLabel="项"
          page={Math.floor((data?.page.offset ?? 0) / (data?.page.limit || pageSize)) + 1}
          pageSize={data?.page.limit || pageSize}
          pages={pages}
          total={total}
          onPage={(nextPage) => {
            setPage(nextPage);
          }}
          onPageSize={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      ) : null}
      <BatchStartConfirmModal
        count={
          selectedCandidates.filter((item) => !item.hasWorkflow || item.workflowStatus === "statement_generated").length
        }
        open={batchConfirmOpen}
        pending={batchStarting || checking}
        disabled={blocked}
        onCancel={() => {
          if (!batchStarting && !checking) setBatchConfirmOpen(false);
        }}
        onConfirm={() => void withCheckedSelection(() => runSelectedBatch("start"))}
      />
      <BatchWithdrawConfirmModal
        count={withdrawableSelected.length}
        open={batchWithdrawOpen}
        pending={batchWithdrawing || checking}
        disabled={blocked}
        onCancel={() => {
          if (!batchWithdrawing) setBatchWithdrawOpen(false);
        }}
        onConfirm={(note) => withCheckedSelection(() => runSelectedBatch("withdraw", note))}
      />
    </SettlementPreviewProvider>
  );
}
