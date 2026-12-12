import { ColumnSettings } from "../../components/ui/ColumnSettings";
import { ResponsivePagination as Pagination } from "../../components/ui/ResponsivePagination";
import { SelectionCheckbox } from "../../components/ui/SelectionCheckbox";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Collapse, Flex, Space, Tag, Typography, type TableProps } from "antd";
import type { ColumnType } from "antd/es/table";
import { useCallback, useContext, useEffect, useRef, useState } from "react";

import type {
  ReceptionExportRequest,
  ReceptionFilterColumn,
  ReceptionListParams,
  ReceptionPreviewSummaryResponse,
  ReceptionRecord,
  ReceptionSortKey,
} from "../../../contracts/reception";
import { CellText } from "../../components/ui/CellText";
import { ListViewControls } from "../../components/ui/ListViewControls";
import { useListPresentation } from "../../components/ui/useListPresentation";
import { ProjectPeopleCopyButton, ProjectPeopleCopyProvider } from "../../components/ProjectPeopleCopyButton";
import { formatPersonNames } from "../../../domain/personNames";
import { abbreviateSupplier, normalizeIntakeOrderIdentifiers } from "../../../domain/intake";
import { ApiError } from "../../api/client";
import { useRevertIntakeBatchStatus } from "../../api/intake";
import { queryKeys } from "../../api/queryKeys";
import { useSession } from "../../api/session";
import {
  useExportReceptions,
  usePreviewReceptions,
  useReceptionFilterOptions,
  useReceptions,
} from "../../api/reception";
import { FilterableColumnTitle } from "../../components/FilterableTableHeader";
import { ConfirmDialog, PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { ActionIcon, CommandBar, DataTable, EmptyState, Modal, ModalPresence } from "../../components/ui";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useLatestRequest } from "../../hooks/useLatestRequest";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useSelectionScope } from "../../hooks/useSelectionScope";
import { DialogActivityContext } from "../../state/dialogActivity";
import { useWorkspaceListScroll, useWorkspaceMemory } from "../../state/workspaceMemory";
import { ReceptionCertificateDrawer } from "./ReceptionCertificateDrawer";
import { ReceptionCertificateSourceModal } from "./ReceptionCertificateSourceModal";

const selectionLimit = 200;
const emptyFilterValues: string[] = [];
const columnDefinitions: Array<{
  key: ReceptionSortKey | "registrationStatus" | "registeredQuantity" | "certificateCount" | "strain";
  label: string;
  width: number;
}> = [
  { key: "receiptDate", label: "接收日期", width: 108 },
  { key: "batchNo", label: "批次编号", width: 144 },
  { key: "pi", label: "项目负责人", width: 114 },
  { key: "registrationStatus", label: "合格证状态", width: 104 },
  { key: "owner", label: "实验负责人", width: 122 },
  { key: "quantity", label: "预约数量", width: 96 },
  { key: "registeredQuantity", label: "登记数量", width: 88 },
  { key: "certificateCount", label: "原件份数", width: 88 },
  { key: "roomName", label: "房间", width: 96 },
  { key: "strain", label: "品系", width: 160 },
  { key: "iacuc", label: "IACUC编号", width: 128 },
  { key: "projectMatched", label: "项目匹配", width: 120 },
  { key: "supplier", label: "购买单位", width: 144 },
  { key: "purchaseOrderNo", label: "采购单号", width: 168 },
];
const labels = Object.fromEntries(columnDefinitions.map(({ key, label }) => [key, label]));
const optionalColumns = {
  pi: labels.pi,
  owner: labels.owner,
  certificateCount: labels.certificateCount,
  roomName: labels.roomName,
  strain: labels.strain,
  supplier: labels.supplier,
  purchaseOrderNo: labels.purchaseOrderNo,
};
const projectLabels: Record<string, string> = { true: "已匹配", false: "未匹配" };

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function ReceptionView() {
  const isMobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const { message } = feedback;
  const [offset, setOffset] = useWorkspaceMemory("reception-list:offset", 0);
  const [limit, setLimit] = useWorkspaceMemory("reception-list:limit", 20);
  const [sortKey, setSortKey] = useWorkspaceMemory<ReceptionSortKey>("reception-list:sortKey", "receiptDate");
  const [sortDir, setSortDir] = useWorkspaceMemory<"asc" | "desc">("reception-list:sortDir", "desc");
  const [columnFilters, setColumnFilters] = useWorkspaceMemory<Record<string, string[]>>("reception-list:filters", {});
  const presentation = useListPresentation(
    "reception-list",
    optionalColumns,
    columnFilters,
    {
      key: sortKey,
      dir: sortDir,
    },
    "receiptDate",
  );
  const [selected, setSelected] = useState<ReceptionRecord[]>([]);
  const [selectionVersion, setSelectionVersion] = useState("");
  const [exportRequest, setExportRequest] = useState<ReceptionExportRequest | null>(null);
  const [certificateTarget, setCertificateTarget] = useState<{ record: ReceptionRecord; file?: File } | null>(null);
  const [certificateSource, setCertificateSource] = useState<ReceptionRecord | null>(null);
  const [receiptReversal, setReceiptReversal] = useState<ReceptionRecord[] | null>(null);
  const revertStatus = useRevertIntakeBatchStatus();
  const session = useSession(false);
  const canWriteReception =
    session.data?.user?.active !== false && ["admin", "room_admin"].includes(session.data?.user?.role ?? "");
  const params: ReceptionListParams = { limit, offset, sortKey, sortDir, columnFilters };
  const query = useReceptions(params);
  const retained = useRetainedListData(query, queryKeys.receptions(params), "receptions");
  useWorkspaceListScroll(
    "reception-list",
    Math.floor(offset / limit) + 1,
    (next) => setOffset((next - 1) * limit),
    retained.blocked || query.isFetching ? undefined : query.data?.page,
    queryKeys.receptionListRoot,
  );
  const data = retained.data;
  const items = data?.items ?? [];
  const page = data?.page ?? { limit, offset: 0, total: 0 };
  const applicationVersion = data?.applicationVersion ?? "";
  const clearSelection = useCallback(() => {
    setSelected([]);
    setExportRequest(null);
  }, []);
  useSelectionScope(JSON.stringify([columnFilters, applicationVersion]), clearSelection, selected.length > 0);
  const selectionBlocked = retained.blocked || (selected.length > 0 && selectionVersion !== applicationVersion);
  const selectedIds = new Set(selected.map((item) => item.id));
  const allPageSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const pageSelected = items.filter((item) => selectedIds.has(item.id)).length;

  function updateSelection(next: ReceptionRecord[]) {
    if (selectionBlocked) return;
    if (next.length > selectionLimit) {
      void message.info(`每次最多导出 ${selectionLimit} 个批次，请减少选择。`);
      return;
    }
    setSelectionVersion(applicationVersion);
    setSelected(next);
  }

  function applyFilter(key: ReceptionFilterColumn, values: string[]) {
    setColumnFilters((current) => {
      const next = { ...current };
      if (values.length) next[key] = values;
      else delete next[key];
      return next;
    });
    setOffset(0);
  }

  async function confirmReceiptRevert() {
    if (!receiptReversal) return;
    try {
      const { items: reverted } = await revertStatus.mutateAsync({
        action: "receipt",
        items: receiptReversal.map((item) => ({ id: item.batchId, updatedAt: item.updatedAt })),
      });
      clearSelection();
      const remaining = Math.max(page.total - reverted.length, 1);
      setOffset((current) => Math.min(current, Math.floor((remaining - 1) / limit) * limit));
      feedback.success("已撤回接收", `共 ${reverted.length} 个批次已退回待接收批次列表。`);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        clearSelection();
        void query.refetch();
      }
      throw error;
    }
  }

  const columns: TableProps<ReceptionRecord>["columns"] = [
    {
      key: "selection",
      fixed: "left",
      width: 48,
      minWidth: 48,
      title: (
        <SelectionCheckbox
          aria-label="全选当前页"
          checked={allPageSelected}
          indeterminate={pageSelected > 0 && !allPageSelected}
          disabled={selectionBlocked || !items.length}
          onChange={() =>
            updateSelection(
              allPageSelected
                ? selected.filter((item) => !items.some((row) => row.id === item.id))
                : [...selected, ...items.filter((item) => !selectedIds.has(item.id))],
            )
          }
        />
      ),
      render: (_, item) => (
        <SelectionCheckbox
          aria-label={`选择 ${item.batchNo}`}
          checked={selectedIds.has(item.id)}
          disabled={selectionBlocked}
          onChange={(checked) =>
            updateSelection(checked ? [...selected, item] : selected.filter((row) => row.id !== item.id))
          }
        />
      ),
    },
    ...columnDefinitions.map<ColumnType<ReceptionRecord>>(({ key, label, width }) => {
      if (key === "registrationStatus")
        return {
          key,
          title: label,
          width,
          minWidth: 104,
          render: (_, { registrationStatus: status }) => (
            <Tag color={status === "confirmed" ? "green" : status === "stale" ? "gold" : undefined}>
              {status === "confirmed" ? "已确认登记" : status === "stale" ? "待重新核对" : "未确认登记"}
            </Tag>
          ),
        };
      if (key === "registeredQuantity")
        return {
          key,
          title: label,
          width,
          align: "right",
          render: (_, { registrationStatus: status, registeredQuantity }) => {
            if (registeredQuantity == null || (status !== "confirmed" && status !== "stale")) return "—";
            return status === "stale" ? `${registeredQuantity} 只（待核对）` : `${registeredQuantity} 只`;
          },
        };
      if (key === "certificateCount")
        return {
          key,
          title: label,
          width,
          align: "right",
          render: (_, item) => `${item.certificateCount ?? 0} 份`,
        };
      if (key === "strain")
        return {
          key,
          title: label,
          dataIndex: key,
          width,
          render: (value: string) => (isMobile ? value || "—" : <CellText text={value || "—"} />),
        };
      return {
        key,
        width,
        minWidth: key === "quantity" ? 96 : Math.min(width, 56 + label.length * 14),
        align: key === "quantity" ? "right" : undefined,
        title: (
          <ReceptionColumnTitle
            column={key}
            label={label}
            params={params}
            onFilter={(values) => {
              if (key !== "quantity") applyFilter(key, values);
            }}
            onSort={() => {
              setSortKey(key);
              setSortDir(sortKey === key && sortDir === "asc" ? "desc" : "asc");
              setOffset(0);
            }}
          />
        ),
        render: (_: unknown, item: ReceptionRecord) => {
          if (key === "owner") return <ProjectPeopleCopyButton item={item} disabled={retained.blocked} />;
          if (key === "quantity") return item.quantity == null ? "—" : `${item.quantity} 只`;
          if (key === "projectMatched")
            return (
              <Tag color={item.projectMatched ? "green" : "gold"}>{item.projectMatched ? "已匹配" : "未匹配"}</Tag>
            );
          if (key === "receiptDate")
            return item.receiptDateSource === "original" ? (
              <Space orientation="vertical" size={0}>
                <span>{item.receiptDates.join("、") || "—"}</span>
                <Tag color="gold">原记录，待确认</Tag>
              </Space>
            ) : (
              item.receiptDates.join("、") || "—"
            );
          const value =
            key === "purchaseOrderNo" || key === "orderNo" ? normalizeIntakeOrderIdentifiers(item)[key] : item[key];
          const text =
            key === "supplier"
              ? abbreviateSupplier(String(value || ""))
              : key === "pi"
                ? formatPersonNames(String(value || ""))
                : value;
          const displayText = String(
            text === "" || text == null ? (key === "purchaseOrderNo" || key === "orderNo" ? "-" : "—") : text,
          );
          return (
            <CellText
              text={displayText}
              fullText={key === "supplier" && value ? String(value) : displayText}
              copyable={Boolean(value) && ["purchaseOrderNo", "orderNo", "batchNo", "iacuc"].includes(key)}
            />
          );
        },
      };
    }),
    {
      key: "actions",
      title: "操作",
      fixed: "right",
      width: 120,
      minWidth: 112,
      render: (_, item) => {
        const confirmed = item.registrationStatus === "confirmed";
        const needsReview = item.registrationStatus === "stale";
        const hasCertificate = Boolean(item.certificateCount || item.registrationUpdatedAt || confirmed || needsReview);
        const primaryAction = canWriteReception && !hasCertificate;
        const awaitingConfirmation = canWriteReception && hasCertificate && !confirmed && !needsReview;
        return (
          <Button
            size="small"
            block
            color={
              primaryAction
                ? "primary"
                : needsReview && canWriteReception
                  ? "orange"
                  : awaitingConfirmation
                    ? "primary"
                    : "blue"
            }
            variant={primaryAction ? "solid" : awaitingConfirmation ? "outlined" : "filled"}
            disabled={retained.blocked}
            onClick={() => {
              if (hasCertificate || !canWriteReception) {
                setCertificateTarget({ record: item });
              } else {
                setCertificateSource(item);
              }
            }}
          >
            {!canWriteReception
              ? "查看合格证"
              : needsReview
                ? "重新核对"
                : confirmed
                  ? "查看/编辑"
                  : hasCertificate
                    ? "核对登记"
                    : "合格证识别"}
          </Button>
        );
      },
    },
  ];

  return (
    <section className="workspace-view reception-workspace" data-feature="reception">
      <CommandBar
        ariaLabel="接收列表操作"
        title="接收列表"
        sticky="selection"
        description={`仅展示已接收批次，每次最多选择 ${selectionLimit} 个。项目和负责人按 IACUC 匹配动物实验申请汇总表；导出预填内容需要人工核对。`}
        context={
          data ? (
            <Tag>
              {retained.retained ? "上次结果" : ""}共 {page.total} 个批次
            </Tag>
          ) : null
        }
        selection={{ count: selected.length, onClear: clearSelection, pending: revertStatus.isPending }}
        responsiveActions={[
          ...(canWriteReception && selected.length
            ? [
                {
                  key: "revert-receipt",
                  label: "撤回接收",
                  icon: <ActionIcon name="undo" />,
                  disabled: selectionBlocked || revertStatus.isPending,
                  loading: revertStatus.isPending,
                  onClick: () => setReceiptReversal(selected),
                },
              ]
            : []),
          {
            key: "refresh",
            label: "刷新",
            icon: <ActionIcon name="refresh" />,
            loading: query.isFetching,
            onClick: () => void query.refetch(),
          },
        ]}
        actions={
          isMobile && Object.keys(columnFilters).length ? (
            <Button
              icon={<ActionIcon name="clear" />}
              onClick={() => {
                setColumnFilters({});
                setOffset(0);
              }}
            >
              清空筛选
            </Button>
          ) : null
        }
        primaryAction={
          selected.length > 0 && (
            <Button
              icon={<ActionIcon name="download" />}
              type="primary"
              disabled={selectionBlocked || !selected.length}
              onClick={() =>
                setExportRequest({
                  ids: selected.map((item) => item.id),
                  expectedVersions: Object.fromEntries(selected.map((item) => [item.id, item.updatedAt])),
                  expectedApplicationVersion: applicationVersion,
                  expectedRegistrationVersions: Object.fromEntries(
                    selected.map((item) => [item.id, item.registrationUpdatedAt ?? null]),
                  ),
                })
              }
            >
              导出Excel
            </Button>
          )
        }
      />
      <div className="workspace-body">
        <Flex className="reception-stack" gap={16} vertical>
          {query.isError && data ? (
            <Alert
              showIcon
              type="error"
              title="接收列表更新失败，暂显示上次成功结果；选择和导出已暂停"
              description={errorMessage(query.error, "请检查服务连接后重试。")}
              action={
                <Button
                  icon={<ActionIcon name="refresh" />}
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  重试
                </Button>
              }
            />
          ) : null}
          {!data ? (
            retained.loading ? (
              <PageSkeleton label="接收列表" variant="table" />
            ) : (
              <PageState
                title="接收列表加载失败"
                detail={errorMessage(query.error, "请检查服务连接后重试。")}
                retry={() => void query.refetch()}
              />
            )
          ) : (
            <Card className="reception-list-card" classNames={{ body: "reception-list-body" }}>
              <Flex gap={16} vertical>
                <div
                  aria-label="接收批次列表"
                  aria-busy={query.isFetching}
                  className="reception-table-region"
                  role="region"
                  tabIndex={0}
                >
                  {!isMobile && (
                    <ListViewControls
                      filters={columnFilters}
                      labels={labels}
                      clearLabel="清空筛选"
                      valueLabels={Object.fromEntries(
                        Object.keys(columnFilters).map((key) => [
                          key,
                          key === "projectMatched" ? projectLabels : { "": "未填写" },
                        ]),
                      )}
                      refreshing={query.isFetching}
                      onFiltersChange={(next) => {
                        setColumnFilters(next);
                        setOffset(0);
                      }}
                    />
                  )}
                  <ProjectPeopleCopyProvider>
                    <DataTable<ReceptionRecord>
                      size={presentation.density}
                      presentation={presentation}
                      rowClassName={(item) => (selectedIds.has(item.id) ? "reception-selected-row" : "")}
                      columns={columns}
                      dataSource={items}
                      rowKey="id"
                      resizeKey="reception-list"
                      mobileSummary={[
                        "batchNo",
                        "receiptDate",
                        "pi",
                        "registrationStatus",
                        "quantity",
                        "registeredQuantity",
                      ]}
                      pagination={false}
                      refreshing={isMobile ? query.isFetching : undefined}
                      locale={{
                        emptyText: (
                          <EmptyState
                            title="暂无匹配的已接收批次"
                            detail="可调整列筛选；批次确认接收后会显示在此处。"
                          />
                        ),
                      }}
                    />
                  </ProjectPeopleCopyProvider>
                </div>
                <Flex align="center" className="reception-list-pagination" gap={12} justify="space-between" wrap>
                  <Typography.Text className="reception-page-summary" type="secondary">
                    {items.length ? `第 ${page.offset + 1}–${page.offset + items.length} 条，` : ""}共 {page.total}{" "}
                    个批次
                    <ColumnSettings view={presentation} />
                  </Typography.Text>
                  <Pagination
                    current={Math.floor(page.offset / page.limit) + 1}
                    pageSize={page.limit}
                    total={page.total}
                    responsive
                    showSizeChanger={{ "aria-label": "每页显示条数" }}
                    pageSizeOptions={[10, 20, 50, 100]}
                    onChange={(next, nextLimit) => {
                      setLimit(nextLimit);
                      setOffset(nextLimit !== limit ? 0 : (next - 1) * nextLimit);
                    }}
                  />
                </Flex>
              </Flex>
            </Card>
          )}
        </Flex>
      </div>
      <ModalPresence>
        {certificateSource ? (
          <ReceptionCertificateSourceModal
            key={`source-${certificateSource.batchId}`}
            onClose={() => setCertificateSource(null)}
            onFile={(file) => {
              if (retained.blocked || !canWriteReception) return false;
              setCertificateTarget({ record: certificateSource, file });
              setCertificateSource(null);
              return true;
            }}
          />
        ) : certificateTarget ? (
          <ReceptionCertificateDrawer
            key={certificateTarget.record.batchId}
            record={certificateTarget.record}
            initialFile={certificateTarget.file}
            onClose={() => setCertificateTarget(null)}
            onSaved={() => {
              clearSelection();
              setCertificateTarget(null);
            }}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {receiptReversal ? (
          <ConfirmDialog
            title="撤回接收"
            message={`将 ${receiptReversal.length} 个批次退回待接收批次列表。饲养批次保留已打印状态，直接取材批次恢复为待接收。`}
            confirmLabel="确认撤回"
            pending={revertStatus.isPending}
            onCancel={() => setReceiptReversal(null)}
            onConfirm={confirmReceiptRevert}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {exportRequest ? (
          <ReceptionExportDialog
            key={JSON.stringify(exportRequest)}
            request={exportRequest}
            blocked={selectionBlocked}
            onClose={() => setExportRequest(null)}
          />
        ) : null}
      </ModalPresence>
    </section>
  );
}

function ReceptionColumnTitle({
  column,
  label,
  params,
  onSort,
  onFilter,
}: {
  column: ReceptionSortKey;
  label: string;
  params: ReceptionListParams;
  onSort: () => void;
  onFilter: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const filterable = column !== "quantity";
  const options = useReceptionFilterOptions(filterable ? column : "batchNo", params.columnFilters, open && filterable);
  return (
    <FilterableColumnTitle
      label={label}
      values={params.columnFilters[column] ?? emptyFilterValues}
      options={(options.data?.items ?? []).map((option) =>
        column === "purchaseOrderNo"
          ? { ...option, label: normalizeIntakeOrderIdentifiers({ purchaseOrderNo: option.label }).purchaseOrderNo }
          : column === "projectMatched"
            ? { ...option, label: projectLabels[option.value] ?? option.label }
            : option,
      )}
      dateHierarchy={column === "receiptDate" ? "day" : undefined}
      filterable={filterable}
      loading={options.isFetching}
      error={options.isError ? "无法读取筛选选项，请重试" : undefined}
      onRetry={() => void options.refetch()}
      onOpenChange={setOpen}
      onSort={onSort}
      onFilter={onFilter}
    />
  );
}

function ReceptionExportDialog({
  request,
  blocked,
  onClose,
}: {
  request: ReceptionExportRequest;
  blocked: boolean;
  onClose: () => void;
}) {
  const feedback = useOperationFeedback();
  const { mutateAsync: preview } = usePreviewReceptions();
  const download = useExportReceptions();
  const active = useContext(DialogActivityContext);
  const [result, setResult] = useState<ReceptionPreviewSummaryResponse | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);
  const { begin } = useLatestRequest();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const isCurrent = begin();
    setResult(null);
    setError("");
    void preview({ ...request, signal: controller.signal }).then(
      (response) => {
        if (!controller.signal.aborted && isCurrent()) setResult(response);
      },
      (reason: unknown) => {
        if (!controller.signal.aborted && isCurrent()) setError(errorMessage(reason, "导出预览加载失败，请重试。"));
      },
    );
    return () => controller.abort();
  }, [active, attempt, begin, preview, request]);

  async function exportExcel() {
    if (busy.current || !result || blocked) return;
    busy.current = true;
    setError("");
    const isCurrent = begin();
    try {
      await download.mutateAsync({
        ...request,
        expectedApplicationVersion: result.applicationVersion,
        expectedRegistrationVersions: result.registrationVersions,
      });
      if (!isCurrent()) return;
      feedback.success("接收记录 Excel 已生成，下载已开始");
      onClose();
    } catch (reason) {
      if (isCurrent()) setError(errorMessage(reason, "Excel 导出失败，请重试。"));
    } finally {
      busy.current = false;
    }
  }
  const warnings = result
    ? [
        ...new Set([
          ...result.warnings,
          ...result.items.flatMap((item) => item.warnings.map((warning) => `${item.batchNo}：${warning}`)),
        ]),
      ]
    : [];
  return (
    <Modal
      open
      title="导出接收记录 Excel"
      aria-label="导出接收记录 Excel"
      width={720}
      mask={{ closable: !download.isPending }}
      keyboard={!download.isPending}
      closable={!download.isPending}
      onCancel={onClose}
      footer={
        <Space>
          <Button disabled={download.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            icon={<ActionIcon name="download" />}
            type="primary"
            loading={download.isPending}
            disabled={!result || blocked}
            onClick={() => void exportExcel()}
          >
            确认导出
          </Button>
        </Space>
      }
    >
      {!result ? (
        error ? (
          <Alert
            showIcon
            type="error"
            title="导出预览加载失败"
            description={error}
            action={
              <Button icon={<ActionIcon name="refresh" />} onClick={() => setAttempt((value) => value + 1)}>
                重试
              </Button>
            }
          />
        ) : (
          <PageSkeleton embedded label="接收导出预览" variant="detail" />
        )
      ) : (
        <Flex gap={16} vertical>
          {error ? <Alert showIcon type="error" title={error} /> : null}
          <Typography.Text strong>
            已选择 {result.items.length} 个批次，Excel 共 {result.rowCount} 行
          </Typography.Text>
          <Alert
            showIcon
            type="warning"
            title="导出内容为来源预填，需人工核对"
            description="批次资料来自已接收记录，项目及负责人按 IACUC 匹配动物实验申请汇总表。预填字段和识别明细尚未构成人工确认的接收凭证，缺失项需补充核对。"
          />
          {blocked ? <Alert type="error" showIcon title="列表数据暂不可用，请关闭预览并刷新列表后重试" /> : null}
          <Collapse
            items={[
              ...(warnings.length
                ? [
                    {
                      key: "warnings",
                      label: `缺失与核对提示（${warnings.length}）`,
                      children: (
                        <ul>
                          {warnings.map((warning) => (
                            <li key={warning}>{warning}</li>
                          ))}
                        </ul>
                      ),
                    },
                  ]
                : []),
              {
                key: "sources",
                label: "查看字段来源",
                children: (
                  <Flex gap={12} vertical>
                    {result.items.map((item) => (
                      <div key={item.id}>
                        <Typography.Text strong>{item.batchNo}</Typography.Text>
                        <Typography.Paragraph type="secondary">
                          IACUC：{item.iacuc || "未填写"}；项目：{item.projectMatched ? "已匹配" : "未匹配"}
                          ；汇总表来源：{item.source.applicationSource || "无匹配来源"}；来源更新时间：
                          {item.source.applicationUpdatedAt || "未知"}；批次更新时间：{item.source.batchUpdatedAt}
                        </Typography.Paragraph>
                      </div>
                    ))}
                  </Flex>
                ),
              },
            ]}
          />
        </Flex>
      )}
    </Modal>
  );
}
