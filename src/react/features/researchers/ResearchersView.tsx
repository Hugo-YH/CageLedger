import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ReloadOutlined, SearchOutlined, UploadOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Typography } from "antd";
import { useMemo, useState } from "react";

import type { Researcher, ResearcherImportResult } from "../../../contracts/researchers";
import type { SessionUser } from "../../api/contracts";
import { useResearchers } from "../../api/researchers";
import { queryKeys } from "../../api/queryKeys";
import { PageSkeleton, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { CellText } from "../../components/ui/CellText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListViewControls } from "../../components/ui/ListViewControls";
import { useListPresentation } from "../../components/ui/useListPresentation";
import { Card as MobileCard } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { DataTable, ModalPresence } from "../../components/ui";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ResearcherDetailDialog } from "./ResearcherDetailDialog";
import { ResearcherImportDialog } from "./ResearcherImportDialog";

const optionalColumns = { alias: "别名", department: "部门", position: "职务", mobile: "手机", email: "邮箱" };

export function ResearchersView({ user }: { user: SessionUser }) {
  const mobile = useIsMobileLayout();
  const Panel = mobile ? MobileCard : Card;
  const canEdit = user.role === "admin";
  const feedback = useOperationFeedback();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [department, setDepartment] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const params = useMemo(() => ({ q, department, limit, offset: (page - 1) * limit }), [q, department, limit, page]);
  const list = useResearchers(params);
  const { data, loading, blocked } = useRetainedListData(list, queryKeys.researchers(params), "researchers");
  const shownSize = data?.page.limit || limit;
  const shownPage = data ? Math.floor(data.page.offset / shownSize) + 1 : page;
  const filters = { q: q ? [q] : [], department: department ? [department] : [] };
  const presentation = useListPresentation("researchers", optionalColumns, filters);

  function renderText(value: string) {
    return mobile ? value : <CellText text={value || "—"} />;
  }
  function renderContact(value: string) {
    return mobile || !value ? value || "—" : <CellText text={value} copyable copyLabel="复制完整内容" />;
  }
  function imported(result: ResearcherImportResult) {
    const { counts } = result;
    feedback.success(
      "实验人员信息已导入",
      `新增 ${counts.created} 人，更新 ${counts.updated} 人，未变 ${counts.unchanged} 人，错误 ${counts.invalid} 行${result.replayed ? "（已核对同次请求结果）" : ""}`,
    );
    setImportOpen(false);
  }
  function chooseDepartment(value?: string) {
    setDepartment(value);
    setPage(1);
  }
  function applySearch(value: string) {
    setQ(value.trim());
    setPage(1);
  }
  return (
    <section className="workspace-view researchers-workspace" data-feature="researchers">
      <WorkspaceToolbar
        title="实验人员目录"
        ariaLabel="实验人员目录"
        context={
          !mobile && (
            <Typography.Text type="secondary">
              {canEdit ? "管理员可导入和编辑联系方式" : "当前账号可检索、查看人员资料"}
            </Typography.Text>
          )
        }
        description="独立实验人员通讯录。账号用于识别同一人员，与系统登录账号独立；同名、同手机号的不同账号分别保留。"
        responsiveActions={[
          {
            key: "refresh",
            label: "刷新",
            icon: <ReloadOutlined aria-hidden />,
            loading: list.isFetching,
            onClick: () => void list.refetch(),
          },
        ]}
        primaryAction={
          canEdit ? (
            <Button type="primary" icon={<UploadOutlined aria-hidden />} onClick={() => setImportOpen(true)}>
              导入 Excel
            </Button>
          ) : undefined
        }
      />
      <div className="workspace-body researchers-workspace-body">
        <Panel className="researchers-list-card">
          <div className="researchers-filters">
            <ResponsiveSearch
              allowClear
              aria-label="搜索实验人员"
              placeholder="姓名、别名、账号、手机或邮箱"
              value={search}
              onChange={(value) => {
                setSearch(value);
                if (!value) {
                  setQ("");
                  setPage(1);
                }
              }}
              onSearch={applySearch}
              enterButton={<SearchOutlined aria-label="搜索" />}
            />
            <Select
              aria-label="按部门筛选"
              placeholder="全部部门"
              allowClear
              showSearch={mobile ? { optionFilterProp: "label" } : true}
              value={department}
              options={data?.departments.map((value) => ({ label: value, value })) ?? []}
              onChange={chooseDepartment}
            />
          </div>
          {!mobile && (
            <ListViewControls
              filters={filters}
              labels={{ q: "关键词", department: "部门" }}
              emptyHint="全部实验人员"
              onFiltersChange={(next) => {
                if (!next.q) {
                  setQ("");
                  setSearch("");
                }
                chooseDepartment(next.department?.[0]);
              }}
              density={presentation.density}
              onDensity={presentation.setDensity}
              presentation={presentation}
              refreshing={Boolean(data && list.isFetching)}
            />
          )}
          {list.isError ? (
            <Alert
              showIcon
              type="error"
              title={data ? "列表刷新失败，当前显示上次结果；已完成的保存不受影响" : "实验人员列表加载失败"}
              action={
                <Button icon={<ReloadOutlined aria-hidden />} onClick={() => void list.refetch()}>
                  重试
                </Button>
              }
            />
          ) : null}
          {loading ? (
            <PageSkeleton label="实验人员" variant="table" />
          ) : data ? (
            <DataTable<Researcher>
              mobileSummary={["name", "account", "department"]}
              aria-label="实验人员目录"
              resizeKey="researchers"
              presentation={presentation}
              size={presentation.density}
              sticky={!mobile && shownSize > 10}
              rowKey="id"
              dataSource={data.items}
              refreshing={mobile ? list.isFetching : undefined}
              columns={[
                { title: "姓名", dataIndex: "name", width: 104, render: renderText },
                { title: "账号", dataIndex: "account", width: 148, render: renderContact },
                { title: "别名", dataIndex: "alias", width: 96, render: renderText },
                { title: "部门", dataIndex: "department", width: 164, render: renderText },
                { title: "职务", dataIndex: "position", width: 104, render: renderText },
                { title: "手机", dataIndex: "mobile", width: 132, render: renderContact },
                { title: "邮箱", dataIndex: "email", width: 220, render: renderContact },
                {
                  title: "操作",
                  key: "actions",
                  fixed: "right",
                  width: 108,
                  minWidth: canEdit ? 108 : 72,
                  render: (_, item) => (
                    <Button size="small" disabled={blocked} onClick={() => setSelectedId(item.id)}>
                      {canEdit ? "查看 / 编辑" : "查看"}
                    </Button>
                  ),
                },
              ]}
              pagination={{
                current: shownPage,
                pageSize: shownSize,
                total: data.page.total,
                showSizeChanger: true,
                showTotal: (total) => `共 ${total} 人`,
                onChange: (nextPage, nextLimit) => {
                  setPage(nextLimit === shownSize ? nextPage : 1);
                  setLimit(nextLimit);
                },
              }}
              locale={{
                emptyText: mobile ? (
                  "暂无匹配的实验人员"
                ) : q || department ? (
                  <EmptyState title="暂无匹配的实验人员" detail="请调整关键词或清除部门筛选。" />
                ) : (
                  <EmptyState
                    title="实验人员目录为空"
                    detail={canEdit ? "可通过“导入 Excel”添加人员资料。" : "请联系管理员导入人员资料。"}
                  />
                ),
              }}
            />
          ) : null}
        </Panel>
      </div>
      <ModalPresence>
        {selectedId ? (
          <ResearcherDetailDialog
            key={selectedId}
            id={selectedId}
            canEdit={canEdit}
            onClose={() => setSelectedId(null)}
            onSaved={(item) => {
              feedback.success("实验人员资料已保存", `${item.name || item.account} · ${item.account}`);
              setSelectedId(null);
            }}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {importOpen ? <ResearcherImportDialog onClose={() => setImportOpen(false)} onImported={imported} /> : null}
      </ModalPresence>
    </section>
  );
}
