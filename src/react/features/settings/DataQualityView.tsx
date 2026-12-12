import { SettingsPanel as Card } from "./components/SettingsPanel";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useEffect, useId, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Empty, Flex, Statistic, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import type { DataQualityColumn, DataQualityFinding, DataQualityParams } from "../../../contracts/dataQuality";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useDataQualityIssues, useDataQualityLatestIssues, useDataQualityScans } from "../../api/dataQuality";
import { FilterableColumnTitle } from "../../components/FilterableTableHeader";
import { formatDateTime, PageSkeleton, PageState, Pager } from "../../components/WorkspaceUi";
import { ActionButton, CommandBar, DataTable, ModalPresence } from "../../components/ui";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListViewControls } from "../../components/ui/ListViewControls";
import { useListPresentation } from "../../components/ui/useListPresentation";
import { List, Tag as MobileTag } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { DataQualityDetail } from "./components/DataQualityDetail";

const qualityColumns = { code: "问题分类", reviewStatus: "留档分类" };
const requiredColumns = {};

export function DataQualityView() {
  const mobile = useIsMobileLayout();
  const triggerPrefix = useId();
  const client = useQueryClient();
  const landscapeControl = useMediaQuery("(min-width: 768px) and (max-height: 500px)");
  const scans = useDataQualityScans();
  const archives = scans.data?.pages.flatMap((page) => page.items) || [];
  const [selectedScan, setSelectedScan] = useState("");
  const scanId = selectedScan;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filters, setFilters] = useState<DataQualityParams["columnFilters"]>({});
  const [sort, setSort] = useState<Pick<DataQualityParams, "sortKey" | "sortDir">>({});
  const presentation = useListPresentation("data-quality", requiredColumns, filters, {
    key: sort.sortKey,
    dir: sort.sortDir,
  });
  const [detail, setDetail] = useState<{ scanId: string; issueId: string } | null>(null);
  const params = useMemo(
    () => ({
      limit: pageSize,
      offset: (page - 1) * pageSize,
      columnFilters: filters,
      ...sort,
    }),
    [pageSize, page, filters, sort],
  );
  const latest = useDataQualityLatestIssues(params, !scanId);
  const list = useDataQualityIssues(scanId, params);
  useEffect(() => {
    if (selectedScan || !latest.isSuccess || latest.isFetching || !latest.data?.scan) return;
    const { scan } = latest.data;
    client.setQueryData(queryKeys.dataQualityIssues(scan.id, params), { ...latest.data, scan });
    setSelectedScan(scan.id);
  }, [client, latest.data, latest.isSuccess, latest.isFetching, params, selectedScan]);
  const retained = useRetainedListData(list, queryKeys.dataQualityIssues(scanId, params), `data-quality:${scanId}`);
  const scan = retained.data?.scan || archives.find((item) => item.id === scanId);
  const total = retained.data?.page.total || 0;
  const counts = [
    { title: "留档问题", value: scan?.findingCount || 0 },
    { title: "待核对", value: scan?.needsReview || 0 },
    { title: "保留历史", value: scan?.retainedHistory || 0 },
  ];
  const filtered = Object.values(filters).some((values) => values?.length);
  const emptyTitle = filtered ? "当前筛选无匹配问题" : "本次留档未发现该核查范围内的关联问题";
  function title(column: DataQualityColumn) {
    return (
      <FilterableColumnTitle
        label={qualityColumns[column]}
        values={filters[column] || []}
        options={retained.data?.filterOptions[column] || []}
        onFilter={(values) => {
          setFilters((current) => ({ ...current, [column]: values }));
          setPage(1);
        }}
        onSort={() => {
          setSort((current) => ({
            sortKey: column,
            sortDir: current.sortKey === column && current.sortDir === "asc" ? "desc" : "asc",
          }));
          setPage(1);
        }}
      />
    );
  }
  const columns: TableColumnsType<DataQualityFinding> = [
    { key: "code", title: title("code"), width: 204, render: (_, item) => item.codeLabel },
    {
      key: "reviewStatus",
      title: title("reviewStatus"),
      width: 132,
      render: (_, item) =>
        mobile ? (
          <MobileTag color={item.reviewStatus === "needs_review" ? "warning" : "default"} fill="outline">
            {item.reviewStatusLabel}
          </MobileTag>
        ) : (
          <Tag color={item.reviewStatus === "needs_review" ? "warning" : "default"}>{item.reviewStatusLabel}</Tag>
        ),
    },
    {
      key: "summary",
      title: "问题与关联记录",
      width: 420,
      render: (_, item) => (
        <Flex vertical gap={4}>
          <Typography.Text>{item.summary}</Typography.Text>
          <Typography.Text type="secondary" className="data-quality-record">
            {item.entityTypeLabel} · {item.entityId}
          </Typography.Text>
          {item.referenceId ? (
            <Typography.Text type="secondary" className="data-quality-record">
              引用记录 · {item.referenceId}
            </Typography.Text>
          ) : null}
        </Flex>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: 88,
      minWidth: 72,
      fixed: "right",
      render: (_, item) => (
        <ActionButton
          id={`${triggerPrefix}-issue-${item.id}`}
          size="small"
          disabled={retained.blocked}
          onClick={() => setDetail({ scanId, issueId: item.id })}
        >
          查看
        </ActionButton>
      ),
    },
  ];
  return (
    <section className="workspace-view settings-workspace data-quality-page" data-feature="administration">
      <div className="workspace-body settings-workspace-body">
        <CommandBar
          title="数据核查"
          ariaLabel="数据核查"
          description="展示核查当时的历史关联留档，不代表持续监控或完整业务核查。刷新只重新读取留档。"
          responsiveActions={[
            {
              key: "refresh",
              label: "刷新",
              icon: <ActionIcon name="refresh" />,
              loading: scans.isFetching || latest.isFetching || list.isFetching,
              onClick: () => {
                void scans.refetch();
                if (scanId) void list.refetch();
                else void latest.refetch();
              },
            },
          ]}
        />
        {!scanId && (latest.isPending || latest.isFetching) ? (
          <PageSkeleton label="核查问题" variant="table" />
        ) : !scanId && latest.isError ? (
          <PageState title="核查问题加载失败" detail={latest.error.message} retry={() => latest.refetch()} />
        ) : !scanId && latest.data && !latest.data.scan ? (
          <Card>
            <Empty description="暂无核查留档" />
          </Card>
        ) : (
          <>
            {scans.isError && (
              <Alert
                type="error"
                title={archives.length ? "核查留档更新失败，暂显示上次结果" : "核查留档目录加载失败，仍可查看当前留档"}
                action={<Button onClick={() => void scans.refetch()}>重试</Button>}
              />
            )}
            <Card>
              <div className="data-quality-overview">
                <div>
                  <Flex wrap gap="medium" align="center">
                    <label htmlFor="data-quality-scan">核查留档</label>
                    <Select
                      id="data-quality-scan"
                      aria-label="核查留档"
                      className="data-quality-scan-select"
                      size={landscapeControl ? "large" : undefined}
                      value={scanId}
                      loading={scans.isFetching}
                      options={(scan && !archives.some((item) => item.id === scan.id)
                        ? [scan, ...archives]
                        : archives
                      ).map((item) => ({
                        value: item.id,
                        label: `${formatDateTime(item.scannedAt)} · ${item.trigger === "upgrade" ? "升级核查" : "离线核查"} · ${item.findingCount} 项`,
                      }))}
                      onChange={(value) => {
                        setSelectedScan(value);
                        setPage(1);
                        setFilters({});
                        setSort({});
                        setDetail(null);
                      }}
                    />
                    {scans.hasNextPage ? (
                      <ActionButton
                        icon={<ActionIcon name="history" />}
                        loading={scans.isFetchingNextPage}
                        onClick={() => void scans.fetchNextPage()}
                      >
                        加载更早留档
                      </ActionButton>
                    ) : null}
                  </Flex>
                  {scan ? (
                    <Typography.Paragraph type="secondary" className="data-quality-scope">
                      核查时间：{formatDateTime(scan.scannedAt)} · 核查人员：{scan.actorName}
                      <br />
                      {scan.scope}
                    </Typography.Paragraph>
                  ) : null}
                </div>
                {!mobile && scan && (
                  <div className="data-quality-counts">
                    {counts.map((item) => (
                      <Statistic key={item.title} title={item.title} value={item.value} suffix="项" />
                    ))}
                  </div>
                )}
              </div>
            </Card>
            {mobile && (
              <List className="mobile-settings-counts">
                {counts.map(({ title, value }) => (
                  <List.Item key={title} extra={`${value} 项`}>
                    {title}
                  </List.Item>
                ))}
              </List>
            )}
            <Card>
              {retained.loading ? (
                <PageSkeleton label="核查问题" variant="table" />
              ) : !retained.data && list.isError ? (
                <PageState title="核查问题加载失败" detail={list.error.message} retry={() => list.refetch()} />
              ) : (
                <>
                  {list.isError && (
                    <Alert
                      type="error"
                      title="核查问题更新失败，暂显示上次结果"
                      action={<Button onClick={() => void list.refetch()}>重试</Button>}
                    />
                  )}
                  {!mobile && (
                    <ListViewControls
                      filters={filters}
                      labels={qualityColumns}
                      valueLabels={{
                        code: Object.fromEntries((scan?.categories ?? []).map(({ value, label }) => [value, label])),
                        reviewStatus: { needs_review: "待核对", retained_history: "保留历史" },
                      }}
                      onFiltersChange={(next) => {
                        setFilters(next);
                        setPage(1);
                      }}
                      density={presentation.density}
                      onDensity={presentation.setDensity}
                      refreshing={list.isFetching}
                    />
                  )}
                  <DataTable
                    mobileSummary={["code", "reviewStatus", "summary"]}
                    aria-label="数据核查问题"
                    className="app-data-table"
                    refreshing={mobile ? list.isFetching : undefined}
                    presentation={presentation}
                    sticky={!mobile && (retained.data?.page.limit || pageSize) > 10}
                    size={presentation.density}
                    rowKey="id"
                    columns={columns}
                    dataSource={retained.data?.items || []}
                    pagination={false}
                    scroll={{ x: 844 }}
                    resizeKey="data-quality"
                    locale={{ emptyText: mobile ? emptyTitle : <EmptyState title={emptyTitle} /> }}
                  />
                  <Pager
                    page={retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page}
                    pageSize={retained.data?.page.limit || pageSize}
                    pages={Math.max(Math.ceil(total / (retained.data?.page.limit || pageSize)), 1)}
                    total={total}
                    onPage={setPage}
                    onPageSize={(value) => {
                      setPageSize(value);
                      setPage(1);
                    }}
                  />
                </>
              )}
            </Card>
          </>
        )}
      </div>
      <ModalPresence>
        {detail ? (
          <DataQualityDetail
            key={`${detail.scanId}:${detail.issueId}`}
            selection={detail}
            onClose={() => setDetail(null)}
            afterClose={() => {
              // The card/table breakpoint replaces Ant's original focus target.
              requestAnimationFrame(() => {
                if (document.activeElement === document.body) {
                  document.getElementById(`${triggerPrefix}-issue-${detail.issueId}`)?.focus();
                }
              });
            }}
          />
        ) : null}
      </ModalPresence>
    </section>
  );
}
