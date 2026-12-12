import { QuarantineList, QuarantineTable as Table, QuarantineTabs as Tabs } from "./QuarantineLayout";
import { CellText } from "../../components/ui/CellText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useWorkspacePageSize } from "../../hooks/useListPageSize";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { RecordWorklist } from "./RecordWorklist";
import { BatchOverview } from "./BatchOverview";
import { BatchReportExport } from "./BatchReportExport";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Empty, Space, Tag, Typography } from "antd";
import { useResponsiveConfirm } from "../../components/ui/useResponsiveConfirm";
import { Modal } from "../../components/ui/Modal";
import { useEffect, useState } from "react";

import type {
  QuarantineBatch,
  QuarantineMethod,
  QuarantineTest,
  QuarantineSource,
} from "../../../contracts/quarantine";
import { ApiError } from "../../api/client";
import {
  quarantineBatchesPath,
  useQuarantineBatches,
  useQuarantineCatalog,
  useQuarantineOverview,
  useQuarantineTestDetail,
  useQuarantineWrite,
} from "../../api/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useSaveWorkspaceScroll, useWorkspaceListScroll, useWorkspaceMemory } from "../../state/workspaceMemory";
import { QuarantinePool } from "./QuarantinePool";
import { BatchCompletion } from "./BatchCompletion";
import { BatchEditor } from "./BatchEditor";
import { TestEditor } from "./TestEditor";
import { TestDetail } from "./TestDetail";
import { SupplierHistoryView } from "./SupplierHistory";
import { emptyTest, methodLabels, quarantineStatusColor } from "./shared";
import { PageSkeleton } from "../../components/PageSkeleton";
import { CommandBar, ListRefreshStatus, ModalPresence, RowActions } from "../../components/ui";

const optionalBatchColumns = { sources: "覆盖来源", methods: "检测类型", conclusion: "最终结论" };

function isAccessDenied(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function DetailReadError({
  label,
  error,
  retained,
  retrying,
  retry,
}: {
  label: string;
  error: Error;
  retained: boolean;
  retrying: boolean;
  retry: () => void;
}) {
  return (
    <Alert
      role="alert"
      type={retained ? "warning" : "error"}
      title={retained ? `${label}更新失败，暂显示上次结果` : `无法读取${label}`}
      description={error.message}
      action={
        <Button icon={<ActionIcon name="refresh" />} loading={retrying} onClick={retry}>
          重试读取{label}
        </Button>
      }
    />
  );
}

export function QuarantineView({
  mode,
}: {
  mode: "quarantine-batches" | "quarantine-parasite" | "quarantine-elisa" | "quarantine-pcr" | "quarantine-reports";
}) {
  const confirm = useResponsiveConfirm();
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const isBatchManagement = mode === "quarantine-batches";
  const isReports = mode === "quarantine-reports";
  const [initialSources, setInitialSources] = useState<QuarantineSource[]>([]);
  const saveScroll = useSaveWorkspaceScroll();
  const [search, setSearch] = useWorkspaceMemory(`${mode}:batch-search`, "");
  const [draftSearch, setDraftSearch] = useState(search);
  const [page, setPage] = useWorkspaceMemory(`${mode}:batch-page`, 1);
  const [pageSize] = useWorkspacePageSize(`${mode}:batch-pageSize`);
  const [batchState, setBatchState] = useWorkspaceMemory(`${mode}:batch-state`, "");
  const [batchId, setBatchId] = useState("");
  const [batchEditor, setBatchEditor] = useState<QuarantineBatch | "new" | null>(null);
  const [editor, setEditor] = useState<QuarantineTest | null>(null);
  const [testId, setTestId] = useState("");
  const [reportId, setReportId] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const [recordActions, setRecordActions] = useState<HTMLDivElement | null>(null);
  const [recordPrimary, setRecordPrimary] = useState<HTMLDivElement | null>(null);
  const [tab, setTab] = useWorkspaceMemory<string>(
    `${mode}:tab`,
    isBatchManagement ? "pool" : isReports ? "reports" : "batches",
  );
  const [batchPicker, setBatchPicker] = useState(false);
  const [pendingNewRecord, setPendingNewRecord] = useState(false);
  const [pendingMethod, setPendingMethod] = useState<QuarantineMethod | null>(null);
  const [method, setMethod] = useState<QuarantineMethod>(
    mode === "quarantine-parasite" ? "parasite" : mode === "quarantine-pcr" ? "pcr" : "elisa_mouse",
  );
  const listVisible = !editor && !batchId && tab !== "pool" && tab !== "suppliers";
  const batchMethod =
    batchPicker || isBatchManagement || isReports ? undefined : mode === "quarantine-elisa" ? "elisa" : method;
  const batchFilter = batchPicker ? "" : batchState;
  const batches = useQuarantineBatches(
    search,
    page,
    pageSize,
    (listVisible && isBatchManagement) || batchPicker,
    batchMethod,
    batchFilter,
  );
  const retainedBatches = useRetainedListData(
    batches,
    [...queryKeys.quarantine, quarantineBatchesPath(search, page, pageSize, batchMethod, batchFilter)],
    `quarantine-batches:${mode}:${batchPicker ? "picker" : "list"}:${batchMethod ?? ""}`,
  );
  const batchPage = isAccessDenied(batches.error) ? undefined : retainedBatches.data;
  useWorkspaceListScroll(
    listVisible && isBatchManagement ? "quarantine-batch-list" : null,
    page,
    setPage,
    retainedBatches.blocked || batches.isFetching ? undefined : batches.data?.page,
    queryKeys.quarantine,
  );
  const batchPagination = batchPage
    ? {
        current: Math.floor(batchPage.page.offset / batchPage.page.limit) + 1,
        pageSize: batchPage.page.limit,
        total: batchPage.page.total,
        onChange: setPage,
        showSizeChanger: false,
      }
    : false;
  const batchListFeedback = (
    <>
      {batches.error && (
        <Alert
          showIcon
          type="error"
          title={batchPage ? `${batches.error.message}，暂显示上次结果` : batches.error.message}
          action={
            <Button icon={<ActionIcon name="refresh" />} onClick={() => void batches.refetch()}>
              重试
            </Button>
          }
        />
      )}
      {batchPicker && <ListRefreshStatus active={Boolean(batchPage && batches.isFetching)} />}
      {retainedBatches.loading && <PageSkeleton embedded label="检疫批次" variant="table" />}
    </>
  );
  const detail = useQuarantineOverview(batchId);
  const batchAccessDenied = isAccessDenied(detail.error);
  const batchReadBlocked = Boolean(detail.error);
  const batchReadFeedback = detail.error && (
    <DetailReadError
      label="检疫批次详情"
      error={detail.error}
      retained={Boolean(detail.data) && !batchAccessDenied}
      retrying={detail.isFetching}
      retry={() => void detail.refetch()}
    />
  );
  const editingCurrentBatch = batchEditor && batchEditor !== "new" && batchEditor.id === batchId;
  const catalog = useQuarantineCatalog(pendingNewRecord);
  const tests =
    detail.data?.tests.filter(
      (t) =>
        isReports ||
        isBatchManagement ||
        (mode === "quarantine-elisa" ? t.method.startsWith("elisa") : t.method === method),
    ) ?? [];
  const selected = tests.find((t) => t.id === testId) ?? tests[0];
  const recordId =
    batchId && (!isBatchManagement || Boolean(testId) || Boolean(editor)) && !pendingNewRecord
      ? editor
        ? editor.updatedAt || testId === editor.id
          ? editor.id
          : ""
        : detail.data
          ? (selected?.id ?? "")
          : testId
      : "";
  const record = useQuarantineTestDetail(recordId, recordId === testId ? reportId : "");
  const recordAccessDenied = isAccessDenied(record.error);
  const recordDetail = !recordAccessDenied && record.data?.item.id === selected?.id ? record.data : undefined;
  const displayRecord = recordAccessDenied ? undefined : reportId ? recordDetail?.item : selected;
  const recordReadBlocked = batchReadBlocked || Boolean(record.error);
  function beginTest() {
    const nextMethod = isBatchManagement && selected ? selected.method : method;
    setPendingMethod(nextMethod);
    setPendingNewRecord(true);
  }
  const availableMethods = [...new Set(detail.data?.tests.map((test) => test.method) ?? [])];
  function openTest(identity: string, report = "") {
    setTestId(identity);
    setReportId(report);
  }
  function openBatch(value: string, recordId = "", report = "") {
    if (value && !batchId) saveScroll(mode, true);
    setBatchId(value);
    openTest(recordId, report);
    setExportOpen(false);
    setEditor(null);
    setPendingNewRecord(false);
    setPendingMethod(null);
  }
  function startRecord(value: string) {
    openBatch(value);
    setBatchPicker(false);
    setPendingMethod(method);
    setPendingNewRecord(true);
  }
  function newBatch() {
    setInitialSources([]);
    setBatchEditor("new");
  }
  useEffect(() => {
    if (!pendingNewRecord || catalog.isFetching || catalog.isError || !catalog.data || detail.data?.item.id !== batchId)
      return;
    const nextMethod = pendingMethod ?? method;
    setEditor(emptyTest(batchId, nextMethod, catalog.data.projects[nextMethod] ?? []));
    setPendingNewRecord(false);
    setPendingMethod(null);
  }, [
    batchId,
    catalog.data,
    catalog.isFetching,
    catalog.isError,
    detail.data,
    method,
    pendingMethod,
    pendingNewRecord,
  ]);
  useEffect(() => {
    if (detail.error) setPendingNewRecord(false);
  }, [detail.error]);
  const title = isBatchManagement
    ? "检疫批次"
    : isReports
      ? "检疫报告"
      : mode === "quarantine-elisa"
        ? "ELISA检测"
        : methodLabels[method];
  const currentTypeTitle = mode === "quarantine-elisa" ? "ELISA检测" : methodLabels[method];
  const deleteBatch = useQuarantineWrite();

  function confirmDelete(batch: QuarantineBatch) {
    const content = `确认删除“${batch.name}”吗？已有检测记录的批次不能删除。`;
    void confirm({
      title: "删除检疫批次",
      content,
      okText: "删除",
      danger: true,
      cancelText: "取消",
      onOk: async () => {
        await deleteBatch.mutateAsync({
          path: `batches/${batch.id}`,
          method: "DELETE",
          body: { expectedUpdatedAt: batch.updatedAt },
        });
        if (batchId === batch.id) openBatch("");
        feedback.success("检疫批次已删除", batch.name);
      },
      errorContent: (error) => (
        <>
          <p>{content}</p>
          <Alert showIcon type="error" title={error instanceof Error ? error.message : "删除检疫批次失败，请重试"} />
        </>
      ),
    });
  }
  return (
    <section data-feature="quarantine" className={editor ? "quarantine-editing" : undefined} aria-label={title}>
      {!editor && !batchId && (isBatchManagement || isReports) && (
        <Tabs
          className="quarantine-page-tabs"
          activeKey={tab}
          onChange={(next) => {
            if (next !== tab) saveScroll(mode);
            setTab(next);
          }}
          items={
            isBatchManagement
              ? [
                  { key: "pool", label: "待检疫列表" },
                  { key: "batches", label: "检疫批次列表" },
                ]
              : [
                  { key: "reports", label: "报告列表" },
                  { key: "suppliers", label: "供应商历史" },
                ]
          }
        />
      )}
      {!batchId && isBatchManagement && tab === "pool" ? (
        <QuarantinePool
          onOpen={openBatch}
          onNew={newBatch}
          onCreate={(sources) => {
            setInitialSources(sources);
            setBatchEditor("new");
          }}
        />
      ) : !batchId && tab === "suppliers" ? (
        <SupplierHistoryView onOpen={openBatch} />
      ) : (
        <>
          {listVisible && !isBatchManagement && (
            <RecordWorklist
              title={title}
              description={
                isReports
                  ? "检索已出具报告、查看历史版本与供应商检测趋势。"
                  : "按检测记录管理样本、结果和原始资料，出具报告后保留完整版本。"
              }
              method={isReports ? undefined : mode === "quarantine-elisa" ? "elisa" : method}
              reports={isReports}
              onOpen={openBatch}
              onNew={() => setBatchPicker(true)}
            />
          )}
          {!editor && !batchId && isBatchManagement && (
            <CommandBar
              title={title}
              description="登记覆盖来源、跟踪检测进展并确认整批检疫完成。检测进度按已出具记录统计。"
              context={
                batchPage && (
                  <Tag>
                    {retainedBatches.retained ? "上次结果" : ""}共 {batchPage.page.total} 个批次
                  </Tag>
                )
              }
              ariaLabel={`${title}列表操作`}
              filters={
                <div className="quarantine-filter-grid quarantine-batch-filter-grid">
                  <Select
                    aria-label="批次状态筛选"
                    value={batchState}
                    options={[
                      { value: "", label: "全部批次" },
                      { value: "open", label: "检疫中" },
                      { value: "completed", label: "已检疫" },
                    ]}
                    onChange={(value) => {
                      setBatchState(value);
                      setPage(1);
                    }}
                  />
                  <ResponsiveSearch
                    aria-label="搜索检疫批次"
                    className="quarantine-search"
                    value={draftSearch}
                    onChange={setDraftSearch}
                    placeholder="按检疫批次编号搜索"
                    allowClear
                    onSearch={(v) => {
                      setSearch(v);
                      setPage(1);
                    }}
                  />
                </div>
              }
              primaryAction={
                !isReports && (
                  <Button
                    icon={<ActionIcon name="create" />}
                    type="primary"
                    onClick={isBatchManagement ? newBatch : () => setBatchPicker(true)}
                  >
                    {isBatchManagement ? "新建检疫批次" : `新建${title}记录`}
                  </Button>
                )
              }
            />
          )}
          {listVisible && isBatchManagement && batchListFeedback}
          {listVisible && isBatchManagement && batchPage ? (
            <QuarantineList<QuarantineBatch>
              listKey="quarantine-batch-list"
              label="检疫批次列表"
              refreshing={batches.isFetching}
              optionalColumns={optionalBatchColumns}
              applied={{
                state: {
                  label: "批次状态",
                  value: batchState && (batchState === "completed" ? "已检疫" : "检疫中"),
                  clear: () => {
                    setBatchState("");
                    setPage(1);
                  },
                },
                name: {
                  label: "批次编号",
                  value: search,
                  clear: () => {
                    setDraftSearch("");
                    setSearch("");
                    setPage(1);
                  },
                },
              }}
              locale={{
                emptyText: (
                  <EmptyState
                    title="暂无匹配的检疫批次"
                    detail={
                      search || batchState
                        ? "可更改批次编号或状态筛选。"
                        : "在待检疫列表勾选到货批次，或直接新建检疫批次。"
                    }
                  />
                ),
              }}
              mobileSummary={["name", "sources", "recordCount", "progress", "state"]}
              rowKey="id"
              size="small"
              aria-busy={batches.isFetching}
              dataSource={batchPage.items}
              scroll={{ x: 1000 }}
              pagination={batchPagination}
              columns={[
                {
                  title: "检疫批次",
                  dataIndex: "name",
                  width: 152,
                  minWidth: 112,
                  render: (name: string) =>
                    mobile ? name : <CellText text={name} copyable copyLabel="复制检疫批次" />,
                },
                { title: "覆盖来源", key: "sources", width: 96, align: "right", render: (_, b) => b.sources.length },
                {
                  title: "检测类型",
                  key: "methods",
                  width: 184,
                  minWidth: 168,
                  render: (_, b) =>
                    b.methods?.length ? (
                      <Space wrap>
                        {b.methods?.map((method) => (
                          <Tag key={method}>{methodLabels[method]}</Tag>
                        ))}
                      </Space>
                    ) : (
                      "—"
                    ),
                },
                {
                  title: "检测记录数",
                  dataIndex: "recordCount",
                  align: "right",
                  width: 104,
                  render: (_, b) => b.recordCount ?? 0,
                },
                {
                  title: "已出具数",
                  key: "progress",
                  dataIndex: "issuedCount",
                  align: "right",
                  width: 88,
                  render: (_, b) => b.issuedCount ?? 0,
                },
                {
                  title: "检疫状态",
                  key: "state",
                  width: 104,
                  minWidth: 88,
                  render: (_, b) => {
                    const state = b.completedAt ? "已检疫" : "检疫中";
                    return <Tag color={quarantineStatusColor(state)}>{state}</Tag>;
                  },
                },
                {
                  title: "最终结论",
                  dataIndex: "conclusion",
                  width: 168,
                  render: (value: string) => (mobile ? value : <CellText text={value || "—"} />),
                },
                {
                  title: "操作",
                  key: "actions",
                  width: 184,
                  minWidth: 184,
                  fixed: "right",
                  render: (_, b) => (
                    <RowActions
                      ariaLabel={`${b.name}更多操作`}
                      lowFrequencyActions={
                        isBatchManagement
                          ? [
                              {
                                icon: <ActionIcon name="remove" />,
                                key: `delete-${b.id}`,
                                label: "删除",
                                danger: true,
                                disabled: deleteBatch.isPending || retainedBatches.blocked,
                                onClick: () => confirmDelete(b),
                              },
                            ]
                          : undefined
                      }
                    >
                      <Button
                        size="small"
                        color="primary"
                        variant="filled"
                        disabled={retainedBatches.blocked}
                        onClick={() => openBatch(b.id)}
                      >
                        {isBatchManagement ? "查看" : isReports ? "查看报告" : "查看检测记录"}
                      </Button>
                      {isBatchManagement && (
                        <>
                          <Button
                            size="small"
                            disabled={retainedBatches.blocked || Boolean(b.completedAt)}
                            onClick={() => setBatchEditor(b)}
                          >
                            编辑
                          </Button>
                        </>
                      )}
                    </RowActions>
                  ),
                },
              ]}
            />
          ) : null}
          {batchId && !editor && (!detail.data || batchAccessDenied) && (
            <CommandBar
              title={`${title}详情`}
              ariaLabel="检疫批次详情操作"
              actions={
                <Button icon={<ActionIcon name="back" />} onClick={() => openBatch("")}>
                  返回列表
                </Button>
              }
            />
          )}
          {batchId && !editingCurrentBatch && batchReadFeedback}
          {batchId && !editor && detail.data && !batchAccessDenied && <ListRefreshStatus active={detail.isFetching} />}
          {batchId && detail.isLoading && <PageSkeleton label="检疫批次详情" variant="detail" />}
          {detail.data && (
            <>
              {!editor && !batchAccessDenied && (
                <>
                  <CommandBar
                    title={`${isBatchManagement || isReports ? title : currentTypeTitle} · ${detail.data.item.name}`}
                    ariaLabel="检疫批次详情操作"
                    responsiveActions={[
                      {
                        key: "download-summary",
                        label: "下载汇总PDF",
                        icon: <ActionIcon name="download" />,
                        disabled: batchReadBlocked || !detail.data.tests.length,
                        onClick: () => setExportOpen(true),
                      },
                    ]}
                    context={
                      <Space orientation="vertical" size={0}>
                        {(!isBatchManagement || Boolean(testId)) && displayRecord && (
                          <Typography.Text type="secondary">{`${methodLabels[displayRecord.method]} · ${displayRecord.testDate || "日期未填"} · ${displayRecord.state === "issued" ? "已出具" : "草稿"}${displayRecord.retestOf ? " · 复检" : ""}${displayRecord.correctionOf ? " · 更正" : ""}`}</Typography.Text>
                        )}
                      </Space>
                    }
                    filters={
                      !isReports &&
                      !isBatchManagement &&
                      !detail.data.item.completedAt &&
                      mode === "quarantine-elisa" && (
                        <Select
                          aria-label="新建记录动物种类"
                          value={method}
                          options={[
                            { value: "elisa_mouse", label: "小鼠" },
                            { value: "elisa_rat", label: "大鼠" },
                          ]}
                          onChange={setMethod}
                        />
                      )
                    }
                    actions={
                      <>
                        <Button icon={<ActionIcon name="back" />} onClick={() => openBatch("")}>
                          返回列表
                        </Button>
                        {(!isBatchManagement || Boolean(testId)) && selected && (
                          <>
                            {!isReports && !detail.data.item.completedAt && (
                              <Button
                                icon={<ActionIcon name="create" />}
                                loading={pendingNewRecord && !catalog.isError}
                                disabled={batchReadBlocked || pendingNewRecord}
                                onClick={() => beginTest()}
                              >
                                新建检测记录
                              </Button>
                            )}
                            <div ref={setRecordActions} />
                          </>
                        )}
                      </>
                    }
                    primaryAction={
                      isBatchManagement && !testId ? (
                        <Button
                          icon={<ActionIcon name="edit" />}
                          type="primary"
                          disabled={batchReadBlocked || Boolean(detail.data.item.completedAt)}
                          onClick={() => setBatchEditor(detail.data.item)}
                        >
                          编辑检疫批次
                        </Button>
                      ) : selected ? (
                        <div ref={setRecordPrimary} />
                      ) : !isReports && !detail.data.item.completedAt ? (
                        <Button
                          icon={<ActionIcon name="create" />}
                          type="primary"
                          loading={pendingNewRecord && !catalog.isError}
                          disabled={batchReadBlocked || pendingNewRecord}
                          onClick={() => beginTest()}
                        >
                          新建检测记录
                        </Button>
                      ) : undefined
                    }
                  />
                  <BatchReportExport
                    batchId={batchId}
                    open={exportOpen}
                    readBlocked={batchReadBlocked}
                    onClose={() => setExportOpen(false)}
                  />
                  <BatchOverview
                    detail={detail.data}
                    compact={!isBatchManagement || Boolean(testId)}
                    onRecord={openTest}
                  />
                </>
              )}
              {isBatchManagement && !testId && !editor && (
                <BatchCompletion
                  key={detail.data.item.id}
                  detail={detail.data}
                  readBlocked={batchReadBlocked}
                  accessDenied={batchAccessDenied}
                  readFeedback={batchReadFeedback}
                />
              )}
              {(editor || (!batchAccessDenied && (!isBatchManagement || Boolean(testId)))) && (
                <>
                  {pendingNewRecord && catalog.error && (
                    <Alert
                      type="error"
                      title={catalog.error.message}
                      action={
                        <Space>
                          <Button icon={<ActionIcon name="refresh" />} onClick={() => void catalog.refetch()}>
                            重试
                          </Button>
                          <Button
                            onClick={() => {
                              setPendingNewRecord(false);
                              setPendingMethod(null);
                            }}
                          >
                            取消
                          </Button>
                        </Space>
                      }
                    />
                  )}
                  {!batchAccessDenied && record.error && (
                    <DetailReadError
                      label="检测记录详情"
                      error={record.error}
                      retained={Boolean(recordDetail) && !recordAccessDenied}
                      retrying={record.isFetching}
                      retry={() => void record.refetch()}
                    />
                  )}
                  {!editor && !batchAccessDenied && (
                    <Tabs
                      aria-label="检测记录"
                      activeKey={selected?.id}
                      onChange={(value) => {
                        openTest(value);
                        setEditor(null);
                      }}
                      items={tests.map((t) => ({
                        key: t.id,
                        label: `${methodLabels[t.method]} · ${t.testDate || "日期未填"} · ${t.state === "issued" ? "已出具" : "草稿"}${t.retestOf ? " · 复检" : ""}${t.correctionOf ? " · 更正" : ""}`,
                      }))}
                    />
                  )}
                  {editor ? (
                    <TestEditor
                      key={editor.id}
                      initial={editor}
                      attachments={record.data?.item.id === editor.id ? record.data.attachments : []}
                      batch={detail.data.item}
                      readBlocked={recordReadBlocked}
                      accessDenied={batchAccessDenied || recordAccessDenied}
                      onCancel={() => setEditor(null)}
                      onSaved={(test) => openTest(test.id)}
                    />
                  ) : selected && recordDetail ? (
                    <>
                      <ListRefreshStatus active={record.isFetching && !detail.isFetching} />
                      <TestDetail
                        key={`${selected.id}:${reportId}`}
                        test={recordDetail.item}
                        readBlocked={recordReadBlocked}
                        showReports={isReports}
                        reportId={reportId}
                        onReport={(identity) => openTest(selected.id, identity)}
                        actionsContainer={recordActions}
                        primaryContainer={recordPrimary}
                        detail={{
                          item: recordDetail.batch ?? detail.data.item,
                          attachments: recordDetail.attachments,
                          reports: recordDetail.reports,
                        }}
                        onEdit={() => setEditor(recordDetail.item)}
                        onCreated={openTest}
                      />
                    </>
                  ) : selected ? (
                    !record.error && <PageSkeleton label="检测记录详情" variant="detail" />
                  ) : (
                    <Empty
                      description={
                        tests.length ? (
                          "选择检测记录查看内容和报告"
                        ) : isReports ? (
                          "此批次暂无已出具报告。"
                        ) : (
                          <Space orientation="vertical" size={4}>
                            <span>当前{methodLabels[method]}在此批次尚无检测记录。</span>
                            {availableMethods.length > 0 && (
                              <Space wrap>
                                <span>已有：</span>
                                {availableMethods.map((availableMethod) => (
                                  <Tag key={availableMethod}>{methodLabels[availableMethod]}</Tag>
                                ))}
                              </Space>
                            )}
                          </Space>
                        )
                      }
                    >
                      {!isReports && !tests.length && !detail.data.item.completedAt && (
                        <Button
                          icon={<ActionIcon name="create" />}
                          type="primary"
                          loading={pendingNewRecord && !catalog.isError}
                          disabled={batchReadBlocked || pendingNewRecord}
                          onClick={() => beginTest()}
                        >
                          新建{methodLabels[method]}记录
                        </Button>
                      )}
                    </Empty>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      <ModalPresence>
        {batchEditor ? (
          <BatchEditor
            key={batchEditor === "new" ? "new" : batchEditor.id}
            initialSources={initialSources}
            initial={batchEditor === "new" ? undefined : batchEditor}
            readFeedback={
              editingCurrentBatch && batchReadFeedback
                ? { accessDenied: batchAccessDenied, content: batchReadFeedback }
                : undefined
            }
            onClose={() => {
              setBatchEditor(null);
              setPendingNewRecord(false);
            }}
            onSaved={(value) => {
              setBatchEditor(null);
              if (pendingNewRecord) startRecord(value);
              else openBatch(value);
            }}
          />
        ) : null}
      </ModalPresence>
      <Modal
        open={batchPicker}
        title={`新建${title}记录`}
        width={860}
        footer={null}
        onCancel={() => setBatchPicker(false)}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          选择本次检测所属的批次。已有来源会带入样本登记，完成后的批次不可追加检测。
        </Typography.Paragraph>
        <Space wrap>
          {mode === "quarantine-elisa" && (
            <Select
              aria-label="新建记录动物种类"
              value={method}
              options={[
                { value: "elisa_mouse", label: "小鼠" },
                { value: "elisa_rat", label: "大鼠" },
              ]}
              onChange={setMethod}
            />
          )}
          <ResponsiveSearch
            aria-label="搜索待填写检疫批次"
            value={draftSearch}
            onChange={setDraftSearch}
            placeholder="按检疫批次编号搜索"
            allowClear
            onSearch={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
        </Space>
        {batchListFeedback}
        {batchPage && (
          <Table<QuarantineBatch>
            mobileSummary={["name", "state", "sources"]}
            rowKey="id"
            size="small"
            aria-busy={batches.isFetching}
            dataSource={batchPage.items}
            scroll={{ x: 620 }}
            pagination={batchPagination}
            columns={[
              { title: "检疫批次", dataIndex: "name" },
              { title: "覆盖来源", key: "sources", render: (_, batch) => batch.sources.length },
              { title: "状态", key: "state", render: (_, batch) => (batch.completedAt ? "已检疫" : "检疫中") },
              {
                title: "操作",
                key: "actions",
                width: 120,
                render: (_, batch) => (
                  <Button
                    type="primary"
                    disabled={retainedBatches.blocked || Boolean(batch.completedAt)}
                    onClick={() => startRecord(batch.id)}
                  >
                    选择并填写
                  </Button>
                ),
              },
            ]}
          />
        )}
        <Button
          icon={<ActionIcon name="create" />}
          onClick={() => {
            setBatchPicker(false);
            setInitialSources([]);
            setPendingNewRecord(true);
            setBatchEditor("new");
          }}
        >
          没有合适批次，新建检疫批次
        </Button>
      </Modal>
    </section>
  );
}
