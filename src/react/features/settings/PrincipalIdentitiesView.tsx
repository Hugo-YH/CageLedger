import { SettingsPanel as Card } from "./components/SettingsPanel";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Space, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { Fragment, useDeferredValue, useEffect, useMemo, useState } from "react";

import { formatPersonNames } from "../../../domain/personNames";
import { usePrincipalIdentities, useSavePrincipalIdentity } from "../../api/administration";
import type { PrincipalIdentity, SessionUser } from "../../api/contracts";
import { formatDateTime, PageSkeleton, PageState, Pager, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { CommandBar, DataTable } from "../../components/ui";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useAsyncFormAction } from "../../hooks/useAsyncFormAction";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";

const principalTypeOptions = [
  { value: "independent", label: "独立科研人员" },
  { value: "pi", label: "PI" },
];

export function PrincipalIdentitiesView({ user }: { user: SessionUser }) {
  const identities = usePrincipalIdentities(user.role === "admin");
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const rows = useMemo(() => {
    const search = deferredFilter.trim().toLocaleLowerCase("zh-CN");
    return (identities.data?.items || []).filter((item) => item.pi.toLocaleLowerCase("zh-CN").includes(search));
  }, [identities.data?.items, deferredFilter]);
  useEffect(() => setPage(1), [deferredFilter]);
  const pages = Math.max(Math.ceil(rows.length / pageSize), 1);
  const currentPage = Math.min(page, pages);
  const visibleRows = useMemo(
    () => rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [rows, currentPage, pageSize],
  );

  const columns = useMemo<TableColumnsType<PrincipalIdentity>>(
    () => [
      { title: "项目负责人", dataIndex: "pi", key: "pi", render: (value: string) => formatPersonNames(value) },
      {
        title: "负责人身份",
        dataIndex: "principalType",
        key: "principalType",
        width: 220,
        render: (_value, item) => (
          <PrincipalTypeSelect
            key={`${item.pi}:${item.updatedAt}`}
            item={item}
            disabled={user.role !== "admin" || identities.isError}
          />
        ),
      },
      { title: "免费笼数/天", dataIndex: "freeCageAllowance", key: "freeCageAllowance", width: 140, align: "right" },
      {
        title: "更新时间",
        dataIndex: "updatedAt",
        key: "updatedAt",
        width: 188,
        render: (value: string) => <Typography.Text type="secondary">{formatDateTime(value)}</Typography.Text>,
      },
    ],
    [user.role, identities.isError],
  );

  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <WorkspaceToolbar ariaLabel="项目负责人管理" title="项目负责人管理" />
      <div className="workspace-body settings-workspace-body">
        <Card className="settings-data-table-card">
          <CommandBar
            ariaLabel="项目负责人身份"
            description="负责人身份决定每日免费笼数额度。"
            title="项目负责人身份"
            titleSize="section"
            actions={
              <ResponsiveSearch
                allowClear
                aria-label="检索项目负责人"
                onChange={(value) => setFilter(value)}
                placeholder="检索负责人"
                value={filter}
              />
            }
          />
          {identities.isPending && !identities.data ? (
            <PageSkeleton compact label="负责人身份" rows={4} variant="table" />
          ) : identities.isError && !identities.data ? (
            <PageState title="负责人身份加载失败" retry={() => identities.refetch()} />
          ) : (
            <Fragment>
              {identities.isError ? (
                <Alert
                  type="error"
                  title="负责人身份更新失败，暂显示上次结果"
                  action={<Button onClick={() => void identities.refetch()}>重试</Button>}
                />
              ) : null}
              <DataTable
                mobileSummary={["pi", "principalType", "freeCageAllowance"]}
                className="app-data-table"
                columns={columns}
                dataSource={visibleRows}
                locale={{ emptyText: "当前没有匹配的项目负责人。" }}
                pagination={false}
                rowKey="pi"
                resizeKey="principal-identities"
                scroll={{ x: 760 }}
              />
              <Pager
                onPage={setPage}
                onPageSize={(nextSize) => {
                  setPageSize(nextSize);
                  setPage(1);
                }}
                page={currentPage}
                pageSize={pageSize}
                pages={pages}
                total={rows.length}
              />
            </Fragment>
          )}
        </Card>
      </div>
    </section>
  );
}

function PrincipalTypeSelect({ item, disabled }: { item: PrincipalIdentity; disabled: boolean }) {
  const feedback = useOperationFeedback();
  const saveIdentity = useSavePrincipalIdentity();
  const action = useAsyncFormAction("负责人身份保存失败，请重试");
  const [type, setType] = useState(item.principalType);
  const allowance = type === "pi" ? 20 : 10;
  return (
    <div>
      <Space.Compact className="principal-type-action">
        <Select
          aria-label={`${item.pi} 的负责人身份`}
          disabled={disabled || action.pending}
          onChange={setType}
          options={principalTypeOptions}
          value={type}
        />
        <Button
          icon={<ActionIcon name="save" />}
          aria-label={`保存 ${item.pi} 的负责人身份`}
          disabled={disabled || action.pending}
          loading={action.pending}
          onClick={() =>
            void action.run(
              () => saveIdentity.mutateAsync({ ...item, principalType: type, freeCageAllowance: allowance }),
              () => feedback.success("负责人身份已保存", item.pi),
            )
          }
          type="primary"
        >
          保存
        </Button>
      </Space.Compact>
      {action.error ? <Alert role="alert" type="error" title={action.error} showIcon /> : null}
    </div>
  );
}
