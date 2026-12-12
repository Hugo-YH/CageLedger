import { useListPageSize } from "../../hooks/useListPageSize";
import { SettingsPanel as Card } from "./components/SettingsPanel";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Space, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { formatPersonNames } from "../../../domain/personNames";
import { usePrincipalIdentities, useSavePrincipalIdentity } from "../../api/administration";
import type { PrincipalIdentity, SessionUser } from "../../api/contracts";
import { formatDateTime, PageSkeleton, PageState, Pager, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { CommandBar, DataTable } from "../../components/ui";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { CellText } from "../../components/ui/CellText";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";

const principalTypeOptions = [
  { value: "independent", label: "独立科研人员" },
  { value: "pi", label: "PI" },
];

type IdentityEdit = { item: PrincipalIdentity; pending?: boolean; error?: string };

/** The table can unmount a row on search, page change or rotation. Keep its original version and write lock here. */
function useIdentityEdits() {
  const [edits, setEdits] = useState(() => new Map<string, IdentityEdit>());
  const inFlight = useRef(new Set<string>());
  const { mutateAsync } = useSavePrincipalIdentity();
  const feedback = useOperationFeedback();
  useUnsavedChanges(
    edits.size > 0,
    [...edits.values()].some((edit) => edit.pending),
  );

  const update = useCallback((pi: string, edit?: IdentityEdit) => {
    setEdits((current) => {
      const next = new Map(current);
      if (edit) next.set(pi, edit);
      else next.delete(pi);
      return next;
    });
  }, []);
  const save = useCallback(
    async (item: PrincipalIdentity) => {
      const { pi } = item;
      if (inFlight.current.has(pi)) return;
      inFlight.current.add(pi);
      update(pi, { item, pending: true });
      try {
        await mutateAsync(item);
        update(pi);
        feedback.success("负责人身份已保存", pi);
      } catch (cause) {
        update(pi, {
          item,
          error: cause instanceof Error && cause.message ? cause.message : "负责人身份保存失败，请重试",
        });
      } finally {
        inFlight.current.delete(pi);
      }
    },
    [feedback, mutateAsync, update],
  );
  return { edits, update, save };
}

export function PrincipalIdentitiesView({ user }: { user: SessionUser }) {
  const mobile = useIsMobileLayout();
  const identities = usePrincipalIdentities(user.role === "admin");
  const refresh = identities.refetch;
  const { edits, update, save } = useIdentityEdits();
  const [onlyEdited, setOnlyEdited] = useState(false);
  useEffect(() => {
    if (!edits.size) setOnlyEdited(false);
  }, [edits.size]);
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useListPageSize();
  const rows = useMemo(() => {
    const search = deferredFilter.trim().toLocaleLowerCase("zh-CN");
    return (identities.data?.items || []).filter(
      (item) => (!onlyEdited || edits.has(item.pi)) && item.pi.toLocaleLowerCase("zh-CN").includes(search),
    );
  }, [identities.data?.items, deferredFilter, onlyEdited, edits]);
  useEffect(() => setPage(1), [deferredFilter]);
  const pages = Math.max(Math.ceil(rows.length / pageSize), 1);
  const currentPage = Math.min(page, pages);
  const visibleRows = useMemo(
    () => rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [rows, currentPage, pageSize],
  );

  const columns = useMemo<TableColumnsType<PrincipalIdentity>>(
    () => [
      {
        title: "项目负责人",
        dataIndex: "pi",
        key: "pi",
        width: 196,
        render: (value: string) => (mobile ? formatPersonNames(value) : <CellText text={formatPersonNames(value)} />),
      },
      {
        title: "负责人身份",
        dataIndex: "principalType",
        key: "principalType",
        width: 260,
        minWidth: 248,
        render: (_value, item) => (
          <PrincipalTypeSelect
            item={item}
            edit={edits.get(item.pi)}
            onChange={(edit) => update(item.pi, edit)}
            onSave={save}
            onRefresh={() => void refresh()}
            refreshing={identities.isFetching}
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
    [user.role, identities.isError, identities.isFetching, mobile, edits, update, save, refresh],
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
            context={
              identities.data ? (
                <>
                  {!mobile && (
                    <Typography.Text type="secondary" aria-live="polite">
                      {deferredFilter.trim() || onlyEdited
                        ? `匹配 ${rows.length} / ${identities.data.items.length} 人`
                        : `共 ${rows.length} 人`}
                    </Typography.Text>
                  )}
                  {edits.size > 0 && (
                    <Button
                      type="link"
                      size="small"
                      aria-pressed={onlyEdited}
                      onClick={() => {
                        setOnlyEdited(!onlyEdited);
                        setFilter("");
                        setPage(1);
                      }}
                    >
                      {onlyEdited ? "查看全部" : `仅看未保存（${edits.size}）`}
                    </Button>
                  )}
                </>
              ) : undefined
            }
            actions={
              <ResponsiveSearch
                allowClear
                aria-label="检索项目负责人"
                onChange={(value) => setFilter(value)}
                onSearch={mobile ? undefined : () => setPage(1)}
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
                refreshing={identities.isFetching}
                sticky={!mobile && pageSize > 10}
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

function PrincipalTypeSelect({
  item,
  edit,
  disabled,
  refreshing,
  onChange,
  onSave,
  onRefresh,
}: {
  item: PrincipalIdentity;
  edit?: IdentityEdit;
  disabled: boolean;
  refreshing: boolean;
  onChange: (edit?: IdentityEdit) => void;
  onSave: (draft: PrincipalIdentity) => Promise<void>;
  onRefresh: () => void;
}) {
  const draft = edit?.item ?? item;
  // The empty initial version must also conflict with a newly saved identity.
  const stale = !edit?.pending && draft.updatedAt !== item.updatedAt;
  const changed = draft.principalType !== item.principalType;
  const locked = disabled || stale || Boolean(edit?.pending);
  const canSave = changed && !locked && !refreshing;
  const problem = stale ? "此身份已更新，请放弃当前修改后核对最新身份。" : edit?.error;
  return (
    <div>
      <Space.Compact className="principal-type-action">
        <Select<PrincipalIdentity["principalType"]>
          aria-label={`${item.pi} 的负责人身份`}
          disabled={locked}
          onChange={(type) => {
            if (type === item.principalType) onChange();
            else onChange({ item: { ...item, principalType: type, freeCageAllowance: type === "pi" ? 20 : 10 } });
          }}
          options={principalTypeOptions}
          value={draft.principalType}
        />
        <Button
          icon={<ActionIcon name="save" />}
          aria-label={`保存 ${item.pi} 的负责人身份`}
          disabled={!canSave}
          loading={edit?.pending}
          onClick={canSave ? () => void onSave(draft) : undefined}
          type={changed ? "primary" : "default"}
        >
          保存
        </Button>
      </Space.Compact>
      {edit && !edit.pending ? (
        <div aria-live="polite" className="settings-allowance-change">
          <Tag color="warning">未保存</Tag>
          {changed && !stale && (
            <Typography.Text type="secondary">保存后每天免费 {draft.freeCageAllowance} 笼</Typography.Text>
          )}
          <Button type="link" size="small" aria-label={`放弃 ${item.pi} 的修改`} onClick={() => onChange()}>
            放弃修改
          </Button>
        </div>
      ) : null}
      {problem ? (
        <Alert
          role="alert"
          type="error"
          title={problem}
          showIcon
          action={
            !stale && (
              <Button
                type="link"
                size="small"
                loading={refreshing}
                disabled={disabled || refreshing}
                onClick={onRefresh}
              >
                刷新核对
              </Button>
            )
          }
        />
      ) : null}
    </div>
  );
}
