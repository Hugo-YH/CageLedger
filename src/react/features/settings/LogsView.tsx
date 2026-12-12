import { useListPageSize } from "../../hooks/useListPageSize";
import { SettingsPanel as Card } from "./components/SettingsPanel";
import { Fragment, useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Typography } from "antd";
import type { TableColumnsType } from "antd";

import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useAuditEvents } from "../../api/administration";
import type { AuditEvent } from "../../api/contracts";
import { formatDateTime, PageSkeleton, PageState, Pager } from "../../components/WorkspaceUi";
import { CommandBar, DataTable } from "../../components/ui";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { CellText } from "../../components/ui/CellText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRefreshStatus } from "../../components/ui/ListRefreshStatus";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function LogsView() {
  const mobile = useIsMobileLayout();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useListPageSize();
  const query = useAuditEvents(pageSize, (page - 1) * pageSize);
  const retained = useRetainedListData(
    query,
    queryKeys.auditEvents({ limit: pageSize, offset: (page - 1) * pageSize }),
    "audit-events",
  );
  const total = retained.data?.page.total || 0;
  const shownPageSize = retained.data?.page.limit || pageSize;
  const shownPage = retained.data ? Math.floor(retained.data.page.offset / shownPageSize) + 1 : page;
  const columns: TableColumnsType<AuditEvent> = [
    {
      title: "发生时间",
      dataIndex: "at",
      key: "at",
      width: 196,
      render: (at: string) => <Typography.Text type="secondary">{formatDateTime(at)}</Typography.Text>,
    },
    {
      hidden: mobile,
      title: "操作人",
      key: "actorDisplayName",
      dataIndex: "actorDisplayName",
      width: 148,
      render: (actor: string) => <CellText text={actor || "未记录账号"} />,
    },
    {
      hidden: mobile,
      title: "操作类型",
      key: "actionCode",
      dataIndex: "action",
      width: 228,
      render: (action: string) => <CellText text={action || "manual"} copyable copyLabel="复制操作类型" />,
    },
    {
      title: "操作记录",
      dataIndex: "message",
      key: "message",
      width: 380,
      render: (message: string | undefined, item) =>
        mobile ? (
          <div className="audit-table-message">
            <Typography.Text strong>{message || "操作记录"}</Typography.Text>
            <Typography.Text type="secondary">
              {item.actorDisplayName || "未记录账号"} · {item.action || "manual"}
            </Typography.Text>
          </div>
        ) : (
          <CellText text={message || "操作记录"} />
        ),
    },
  ];
  const pages = Math.max(Math.ceil(total / shownPageSize), 1);
  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <div className="workspace-body settings-workspace-body">
        <CommandBar
          title="操作日志"
          ariaLabel="操作日志"
          context={!mobile && retained.data ? <ListRefreshStatus active={query.isFetching} /> : null}
          responsiveActions={
            mobile
              ? undefined
              : [
                  {
                    key: "refresh",
                    label: "刷新日志",
                    icon: <ActionIcon name="refresh" />,
                    loading: query.isFetching,
                    onClick: () => void query.refetch(),
                  },
                ]
          }
        />
        <Card className="settings-log-card">
          {retained.loading ? (
            <PageSkeleton label="操作日志" variant="table" />
          ) : !retained.data && query.isError ? (
            <PageState title="操作日志加载失败" retry={() => query.refetch()} />
          ) : (
            <Fragment>
              {query.isError && (
                <Alert
                  type="error"
                  title="操作日志更新失败，暂显示上次结果"
                  action={<Button onClick={() => void query.refetch()}>重试</Button>}
                />
              )}
              <DataTable
                mobileSummary={["message", "at"]}
                refreshing={mobile ? query.isFetching : undefined}
                sticky={!mobile && shownPageSize > 10}
                className="app-data-table audit-log-table"
                columns={columns}
                dataSource={retained.data?.items || []}
                rowKey="id"
                resizeKey="audit-log"
                locale={{ emptyText: mobile ? "暂无操作日志" : <EmptyState title="暂无操作日志" /> }}
                pagination={false}
              />
              <Pager
                onPage={setPage}
                onPageSize={(nextSize) => {
                  setPageSize(nextSize);
                  setPage(1);
                }}
                page={shownPage}
                pageSize={shownPageSize}
                pages={pages}
                total={total}
              />
            </Fragment>
          )}
        </Card>
      </div>
    </section>
  );
}
