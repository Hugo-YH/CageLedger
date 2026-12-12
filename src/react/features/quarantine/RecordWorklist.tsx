import { listPageParams } from "../../api/pagination";
import { useWorkspacePageSize } from "../../hooks/useListPageSize";
import { QuarantineList, QuarantineDateRange } from "./QuarantineLayout";
import { CellText } from "../../components/ui/CellText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";
import { useWorkspaceMemory, useWorkspaceListScroll } from "../../state/workspaceMemory";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Space, Tag, Typography } from "antd";
import type { QuarantineRecordRow, QuarantineWorklist } from "../../../contracts/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useQuarantineQuery } from "../../api/quarantine";
import { CommandBar } from "../../components/ui";
import { methodLabels, quarantineTestStateColor } from "./shared";
import { tagColors } from "../../../theme/visual-system.mjs";

const sampleColumns = { samples: "样本数", projectCount: "项目数", suppliers: "供应商" };
const optionalRecordColumns = { ...sampleColumns, updatedAt: "最近更新" };
const optionalReportColumns = { ...sampleColumns, issuer: "出具人", updatedAt: "出具时间" };

export function RecordWorklist({
  title = "检测记录",
  description,
  method,
  reports = false,
  onOpen,
  onNew,
}: {
  title?: string;
  description?: string;
  method?: string;
  reports?: boolean;
  onOpen: (batchId: string, testId: string, reportId?: string) => void;
  onNew: () => void;
}) {
  const listKey = `quarantine-records:${reports ? "reports" : (method ?? "all")}`;
  const mobile = useIsMobileLayout();
  const [filters, setFilters] = useWorkspaceMemory(listKey, {
    search: "",
    state: "",
    method: method ?? "",
    dateFrom: "",
    dateTo: "",
  });
  const [page, setPage] = useWorkspaceMemory(listKey + ":page", 1);
  const [pageSize] = useWorkspacePageSize(listKey + ":pageSize");
  const [search, setSearch] = useState(filters.search);
  const params = new URLSearchParams({ ...filters, ...listPageParams(page, pageSize) });
  const path = `${reports ? "reports" : "records"}?${params}`;
  const query = useQuarantineQuery<QuarantineWorklist>(path, true, true);
  const retained = useRetainedListData(
    query,
    [...queryKeys.quarantine, path],
    `quarantine-worklist:${reports}:${filters.method}`,
  );
  useWorkspaceListScroll(
    listKey,
    page,
    setPage,
    retained.blocked || query.isFetching ? undefined : query.data?.page,
    queryKeys.quarantine,
  );
  const set = (key: keyof typeof filters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };
  const setDates = (dateFrom: string, dateTo: string) => {
    setFilters((current) => ({ ...current, dateFrom, dateTo }));
    setPage(1);
  };
  const methodLabel = Object.entries(methodLabels).find(([key]) => key === filters.method)?.[1];
  const applied = {
    search: {
      label: "搜索",
      value: filters.search,
      clear: () => {
        setSearch("");
        set("search", "");
      },
    },
    state: {
      label: "状态",
      value: filters.state && (filters.state === "draft" ? "草稿" : "已出具"),
      clear: () => set("state", ""),
    },
    method: {
      label: "检测方法",
      value: filters.method === method ? "" : methodLabel,
      clear: () => set("method", method ?? ""),
    },
    testDate: {
      label: "检测日期",
      value: filters.dateFrom || filters.dateTo ? `${filters.dateFrom || "不限"} 至 ${filters.dateTo || "不限"}` : "",
      clear: () => setDates("", ""),
    },
  };
  const filtered = Object.values(applied).some((filter) => filter.value);
  const records = retained.data && (
    <QuarantineList<QuarantineRecordRow>
      label={reports ? "已出具检疫报告" : `${title}记录`}
      listKey={listKey}
      optionalColumns={reports ? optionalReportColumns : optionalRecordColumns}
      applied={applied}
      refreshing={query.isFetching}
      mobileSummary={
        reports
          ? ["report", "version", "testDate", "batchName", "method", "state"]
          : ["batchName", "testDate", "method", "state", "result"]
      }
      rowKey="id"
      size="small"
      dataSource={retained.data?.items ?? []}
      scroll={{ x: 1080 }}
      locale={{
        emptyText: (
          <EmptyState
            title={reports ? "暂无符合条件的已出具报告" : "暂无符合条件的检测记录"}
            detail={
              mobile
                ? null
                : filtered
                  ? "可移除筛选条件，或更改搜索关键词。"
                  : reports
                    ? "检测报告出具后，可在这里查看各个版本。"
                    : "新建检测记录后，选择所属检疫批次并填写样本及检测结果。"
            }
          />
        ),
      }}
      pagination={{
        current: retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page,
        pageSize: retained.data?.page.limit || pageSize,
        total: retained.data?.page.total,
        showSizeChanger: false,
        onChange: setPage,
        showTotal: (total) => `共 ${total} 条`,
      }}
      columns={[
        ...(reports
          ? [
              {
                title: "报告编号",
                key: "report",
                width: 208,
                minWidth: 136,
                render: (_: unknown, row: QuarantineRecordRow) => (
                  <Typography.Text strong>
                    {mobile ? (
                      row.number || "—"
                    ) : (
                      <CellText text={row.number || "—"} copyable={Boolean(row.number)} copyLabel="复制报告编号" />
                    )}
                  </Typography.Text>
                ),
              },
              {
                title: "版本",
                key: "version",
                width: 80,
                minWidth: 72,
                render: (_: unknown, row: QuarantineRecordRow) => (row.version == null ? "—" : `第 ${row.version} 版`),
              },
            ]
          : []),
        {
          title: "检测日期",
          dataIndex: "testDate",
          width: 120,
          minWidth: 112,
          render: (value: string) => value || "待填写",
        },
        {
          title: "检疫批次",
          dataIndex: "batchName",
          width: 152,
          minWidth: 112,
          render: (name: string) =>
            mobile ? name : <CellText text={name || "—"} copyable={Boolean(name)} copyLabel="复制检疫批次" />,
        },
        {
          title: "检测方法",
          key: "method",
          render: (_, row) => methodLabels[row.method],
          width: !method || method === "elisa" ? 168 : 112,
        },
        {
          title: "状态",
          key: "state",
          width: 96,
          minWidth: 80,
          render: (_, row) => (
            <Space orientation="vertical" size={0}>
              <Tag color={quarantineTestStateColor(row.state)}>{row.state === "issued" ? "已出具" : "草稿"}</Tag>
              {row.retestOf && <Tag>复检</Tag>}
              {row.correctionOf && <Tag>更正</Tag>}
            </Space>
          ),
        },
        ...(reports
          ? []
          : [
              {
                title: "结果提示",
                key: "result",
                width: 136,
                minWidth: 128,
                render: (_: unknown, row: QuarantineRecordRow) =>
                  row.abnormalCount ? (
                    <Tag className="quarantine-result-hint" color={tagColors.status.warning}>
                      {row.abnormalCount} 项阳性/可疑
                    </Tag>
                  ) : (
                    "—"
                  ),
              },
            ]),
        { title: sampleColumns.samples, key: "samples", dataIndex: "sampleCount", align: "right", width: 80 },
        { title: sampleColumns.projectCount, dataIndex: "projectCount", align: "right", width: 80 },
        {
          title: "供应商",
          key: "suppliers",
          width: 144,
          render: (_, row) =>
            mobile ? row.suppliers.join("、") || "—" : <CellText text={row.suppliers.join("、") || "—"} />,
        },
        ...(reports
          ? [
              {
                title: "出具人",
                key: "issuer",
                width: 100,
                render: (_: unknown, row: QuarantineRecordRow) => row.issuedBy?.name || "—",
              },
            ]
          : []),
        {
          title: reports ? "出具时间" : "最近更新",
          dataIndex: "updatedAt",
          width: 168,
          render: (value: string) => value?.replace("T", " ").slice(0, 19),
        },
        {
          title: "操作",
          key: "actions",
          fixed: "right",
          width: reports ? 104 : 128,
          minWidth: reports ? 104 : 128,
          render: (_, row) => (
            <Button
              size="small"
              color="primary"
              variant="filled"
              disabled={retained.blocked}
              onClick={() => {
                if (reports) onOpen(row.batchId, row.testId, row.id);
                else onOpen(row.batchId, row.testId);
              }}
            >
              {reports ? "查看报告" : "查看检测记录"}
            </Button>
          ),
        },
      ]}
    />
  );
  return (
    <>
      <CommandBar
        title={title}
        description={description}
        ariaLabel={reports ? "报告台账操作" : "检测记录列表操作"}
        context={
          retained.data && (
            <Space wrap aria-live="polite">
              <Tag>
                {retained.retained ? "上次结果" : filtered ? "当前筛选" : "共"} {retained.data.page.total} 条
              </Tag>
              {!reports && !mobile && (
                <>
                  <Tag color={quarantineTestStateColor("draft")}>草稿 {retained.data.summary.draft}</Tag>
                  <Tag color={tagColors.status.success}>已出具 {retained.data.summary.issued}</Tag>
                </>
              )}
            </Space>
          )
        }
        filters={
          <div className="quarantine-filter-grid">
            <ResponsiveSearch
              aria-label="搜索检测记录"
              value={search}
              onChange={setSearch}
              className="quarantine-filter-wide quarantine-search"
              placeholder={reports ? "报告号、批次、供应商或课题组" : "批次、供应商或课题组"}
              allowClear
              onSearch={(value) => set("search", value)}
            />
            {!reports && (
              <Select
                aria-label="检测记录状态"
                value={filters.state}
                options={[
                  { value: "", label: "全部状态" },
                  { value: "draft", label: "草稿" },
                  { value: "issued", label: "已出具" },
                ]}
                onChange={(value) => set("state", value)}
              />
            )}
            {(!method || method === "elisa") && (
              <Select
                aria-label="检测方法筛选"
                className="quarantine-method-select"
                value={filters.method}
                options={[
                  { value: method ?? "", label: method === "elisa" ? "全部ELISA" : "全部检测方法" },
                  ...Object.entries(methodLabels)
                    .filter(([value]) => !method || value.startsWith("elisa"))
                    .map(([value, label]) => ({ value, label })),
                ]}
                onChange={(value) => set("method", value)}
              />
            )}
            <QuarantineDateRange label="检测日期" from={filters.dateFrom} to={filters.dateTo} onChange={setDates} />
          </div>
        }
        primaryAction={
          !reports && (
            <Button icon={<ActionIcon name="create" />} type="primary" onClick={onNew}>
              新建检测记录
            </Button>
          )
        }
        lowFrequencyActions={[
          {
            icon: <ActionIcon name="refresh" />,
            key: "refresh",
            label: "刷新",
            loading: query.isFetching,
            onClick: () => void query.refetch(),
          },
        ]}
      />
      {mobile && !reports && (
        <Space wrap>
          <Tag>当前筛选 {retained.data?.summary.total ?? "—"} 条</Tag>
          <Tag color={quarantineTestStateColor("draft")}>草稿 {retained.data?.summary.draft ?? "—"}</Tag>
          <Tag color={tagColors.status.success}>已出具 {retained.data?.summary.issued ?? "—"}</Tag>
        </Space>
      )}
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
      {retained.loading ? <PageSkeleton embedded label="检测记录" variant="table" /> : records}
    </>
  );
}
