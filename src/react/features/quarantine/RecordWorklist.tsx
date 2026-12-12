import { QuarantineTable as Table, QuarantineDateRange } from "./QuarantineLayout";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";
import { useWorkspaceMemory, useWorkspaceListScroll } from "../../state/workspaceMemory";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Empty as MobileEmpty } from "antd-mobile";
import { useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Empty, Space, Tag, Typography } from "antd";
import type { QuarantineRecordRow, QuarantineWorklist } from "../../../contracts/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useQuarantineQuery } from "../../api/quarantine";
import { CommandBar, HelpPopover, ListRefreshStatus } from "../../components/ui";
import { methodLabels, quarantineTestStateColor } from "./shared";
import { tagColors } from "../../../theme/visual-system.mjs";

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
  const [search, setSearch] = useState(filters.search);
  const params = new URLSearchParams({ ...filters, offset: String((page - 1) * 30) });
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
  const Blank = mobile ? MobileEmpty : Empty;
  const set = (key: keyof typeof filters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };
  const records = retained.data && (
    <Table<QuarantineRecordRow>
      mobileSummary={
        reports
          ? ["report", "batchName", "method", "testDate", "state"]
          : ["batchName", "method", "testDate", "state", "result"]
      }
      rowKey="id"
      size="small"
      dataSource={retained.data?.items ?? []}
      scroll={{ x: 1080 }}
      locale={{
        emptyText: <Blank description={reports ? "暂无符合条件的已出具报告" : "暂无符合条件的检测记录"} />,
      }}
      pagination={{
        current: retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page,
        pageSize: retained.data?.page.limit || 30,
        total: retained.data?.page.total,
        showSizeChanger: false,
        onChange: setPage,
        showTotal: (total) => `共 ${total} 条`,
      }}
      columns={[
        ...(reports
          ? [
              {
                title: "报告编号 / 版本",
                key: "report",
                width: 240,
                render: (_: unknown, row: QuarantineRecordRow) => (
                  <Space orientation="vertical" size={0}>
                    <Typography.Text strong>{row.number}</Typography.Text>
                    <Typography.Text type="secondary">第 {row.version} 版</Typography.Text>
                  </Space>
                ),
              },
            ]
          : []),
        { title: "检疫批次", dataIndex: "batchName", width: 180 },
        { title: "检测方法", key: "method", render: (_, row) => methodLabels[row.method], width: 150 },
        { title: "检测日期", dataIndex: "testDate", width: 120, render: (value: string) => value || "待填写" },
        {
          title: "状态",
          key: "state",
          width: 110,
          render: (_, row) => (
            <Space orientation="vertical" size={0}>
              <Tag color={quarantineTestStateColor(row.state)}>{row.state === "issued" ? "已出具" : "草稿"}</Tag>
              {row.retestOf && <Tag>复检</Tag>}
              {row.correctionOf && <Tag>更正</Tag>}
            </Space>
          ),
        },
        { title: "样本 / 项目", width: 110, render: (_, row) => `${row.sampleCount} / ${row.projectCount}` },
        ...(reports
          ? [
              {
                title: "出具人",
                key: "issuer",
                width: 100,
                render: (_: unknown, row: QuarantineRecordRow) => row.issuedBy?.name || "—",
              },
            ]
          : [
              {
                title: "结果提示",
                key: "result",
                width: 110,
                render: (_: unknown, row: QuarantineRecordRow) =>
                  row.abnormalCount ? <Tag color={tagColors.status.warning}>{row.abnormalCount} 项阳性/可疑</Tag> : "—",
              },
            ]),
        {
          title: "供应商",
          width: 200,
          render: (_, row) => <Typography.Text>{row.suppliers.join("、") || "—"}</Typography.Text>,
        },
        {
          title: reports ? "出具时间" : "最近更新",
          dataIndex: "updatedAt",
          width: 170,
          render: (value: string) => value?.replace("T", " ").slice(0, 19),
        },
        {
          title: "操作",
          key: "actions",
          fixed: "right",
          width: 120,
          render: (_, row) => (
            <Button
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
        ariaLabel={reports ? "报告台账操作" : "检测记录列表操作"}
        context={
          <>
            {description ? <HelpPopover label={`${title}说明`}>{description}</HelpPopover> : null}
            <Space wrap>
              <Typography.Text strong>
                <Typography.Text type="secondary">{retained.data?.page.total ?? "—"} 条</Typography.Text>
              </Typography.Text>
              <ListRefreshStatus active={query.isFetching && !query.isPending} />
            </Space>
          </>
        }
        filters={
          <div className="quarantine-filter-grid">
            <ResponsiveSearch
              aria-label="搜索检测记录"
              value={search}
              onChange={setSearch}
              className="quarantine-filter-wide"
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
            <QuarantineDateRange
              label="检测日期"
              from={filters.dateFrom}
              to={filters.dateTo}
              onChange={(dateFrom, dateTo) => {
                setFilters((current) => ({ ...current, dateFrom, dateTo }));
                setPage(1);
              }}
            />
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
      {!reports && (
        <Space wrap>
          <Tag>当前筛选 {retained.data?.summary.total ?? "—"} 条</Tag>
          <Tag color={quarantineTestStateColor("draft")}>草稿 {retained.data?.summary.draft ?? "—"}</Tag>
          <Tag color={tagColors.status.success}>已出具 {retained.data?.summary.issued ?? "—"}</Tag>
        </Space>
      )}
      {query.error && (
        <Alert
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
        <PageSkeleton embedded label="检测记录" variant="table" />
      ) : retained.data ? (
        mobile ? (
          records
        ) : (
          <Card size="small">{records}</Card>
        )
      ) : null}
    </>
  );
}
