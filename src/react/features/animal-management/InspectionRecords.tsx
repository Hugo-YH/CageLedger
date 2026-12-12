import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useState } from "react";
import { ResponsiveSelector as Selector } from "../../components/ui/ResponsiveSelector";
import { Tag as MobileTag, Empty as MobileEmpty } from "antd-mobile";
import { useSaveWorkspaceScroll, useWorkspaceMemory, useWorkspaceListScroll } from "../../state/workspaceMemory";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Empty, Form, Tag } from "antd";
import type { InspectionModuleCode, SessionUser } from "../../api/contracts";
import { useAnimalInspections } from "../../api/animalManagement";
import { useInspectionPdfDownload } from "./useInspectionPdfDownload";
import { PageSkeleton, PageState, Pager, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { ActionButton } from "../../components/ui/ActionButton";
import { MobilePage } from "../../components/ui/MobilePage";
import { DataTable, ListRefreshStatus, ModalPresence, RowActions } from "../../components/ui";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import type { WorkspaceView } from "../../state/ui";
import { setResumeInspectionId } from "./model";
import { InspectionListError } from "./InspectionListError";
import { InspectionDetailDialog } from "./InspectionDetailDialog";
import { pageSize, moduleLabel, formatDate } from "./inspectionListFormatting";

const listKey = "animal-inspection-records";
const statusOptions = [
  { label: "草稿", value: "draft" },
  { label: "已提交", value: "submitted" },
];
const sortOptions = [
  { label: "更新时间", value: "updatedAt" },
  { label: "巡检人", value: "creator" },
  { label: "饲养间", value: "room" },
  { label: "状态", value: "status" },
];

export function InspectionRecords({ user, navigate }: { user: SessionUser; navigate: (view: WorkspaceView) => void }) {
  const isMobile = useIsMobileLayout();
  const pdf = useInspectionPdfDownload();
  const [offset, setOffset] = useWorkspaceMemory(`${listKey}:offset`, 0);
  const [room, setRoom] = useWorkspaceMemory(`${listKey}:room`, "");
  const [status, setStatus] = useWorkspaceMemory(`${listKey}:status`, "");
  const [sortKey, setSortKey] = useWorkspaceMemory(`${listKey}:sortKey`, "updatedAt");
  const [sortDir, setSortDir] = useWorkspaceMemory<"asc" | "desc">(`${listKey}:sortDir`, "desc");
  const [selectedId, setSelectedId] = useState("");
  const params = { limit: pageSize, offset, room, status, sortKey, sortDir };
  const query = useAnimalInspections(params);
  const retained = useRetainedListData(query, queryKeys.animalInspections(params), "inspection-records");

  const saveScroll = useSaveWorkspaceScroll();
  useWorkspaceListScroll(
    listKey,
    Math.floor(offset / pageSize) + 1,
    (next) => setOffset((next - 1) * pageSize),
    retained.blocked || query.isFetching ? undefined : query.data?.page,
    queryKeys.animalInspectionsRoot,
  );
  function enterInspection() {
    saveScroll(listKey);
    navigate("animal-inspection-entry");
  }
  const items = retained.data?.items || [];
  const page = retained.data?.page || { offset: 0, limit: pageSize, total: 0 };
  const current = Math.floor(page.offset / page.limit) + 1;

  function updateSort(key: string, direction?: "asc" | "desc") {
    setSortKey(key);
    setSortDir(direction || (key === sortKey && sortDir === "asc" ? "desc" : "asc"));
    setOffset(0);
  }

  const refreshStatus = <ListRefreshStatus active={query.isFetching} />;
  const feedback = (
    <>
      {query.isError && retained.data ? (
        <InspectionListError refreshing={query.isFetching} retry={() => void query.refetch()} />
      ) : null}
      {pdf.failure && (
        <Alert
          type="error"
          title={pdf.failure.message}
          action={
            <Button disabled={retained.blocked || !retained.data} onClick={() => void pdf.download(pdf.failure!.id)}>
              重试导出
            </Button>
          }
        />
      )}
    </>
  );
  const roomFilter = (
    <Select
      aria-label="饲养间"
      allowClear
      className="min-select-control"
      options={(retained.data?.filterOptions.rooms || []).map((item) => ({ label: item, value: item }))}
      placeholder="全部饲养间"
      style={isMobile ? { width: "100%" } : undefined}
      value={room || undefined}
      onChange={(value) => {
        setRoom(value || "");
        setOffset(0);
      }}
    />
  );
  const changeStatus = (value?: string) => {
    setStatus(value || "");
    setOffset(0);
  };
  const filters = isMobile ? (
    <div className="inspection-record-filters">
      {roomFilter}
      <Selector
        aria-label="状态"
        columns={3}
        options={[{ label: "全部状态", value: "" }, ...statusOptions]}
        value={[status]}
        onChange={([value]) => changeStatus(value)}
      />
      <div className="inspection-record-sort">
        <Select
          aria-label="排序字段"
          value={sortKey}
          options={sortOptions}
          onChange={(key) => updateSort(key, sortDir)}
        />
        <Button onClick={() => updateSort(sortKey)}>{sortDir === "asc" ? "升序" : "降序"}</Button>
      </div>
    </div>
  ) : (
    <Form className="inspection-list-filters" component="div" layout="inline">
      <Form.Item label="饲养间">{roomFilter}</Form.Item>
      <Form.Item label="状态">
        <Select
          allowClear
          className="min-select-control"
          options={statusOptions}
          placeholder="全部状态"
          value={status || undefined}
          onChange={changeStatus}
        />
      </Form.Item>
    </Form>
  );
  const Panel = isMobile ? "div" : Card;
  const Blank = isMobile ? MobileEmpty : Empty;
  return (
    <>
      <MobilePage
        titleInToolbar
        feature="animal-management"
        title="巡检记录"
        onBack={() => navigate("animal-inspection-entry")}
        desktop={
          isMobile
            ? undefined
            : {
                className: "workspace-view animal-management-workspace",
                bodyClassName: "workspace-body animal-management-body",
                feature: "animal-management",
              }
        }
      >
        <WorkspaceToolbar
          ariaLabel="巡检记录操作"
          title="巡检记录"
          context={refreshStatus}
          filters={filters}
          primaryAction={
            <ActionButton icon={<ActionIcon name="create" />} tone="primary" onClick={enterInspection}>
              新建巡检
            </ActionButton>
          }
        />

        {feedback}
        <Panel className="animal-ant-card inspection-list-panel">
          {!retained.data ? (
            retained.loading ? (
              <PageSkeleton label="巡检记录" variant="table" />
            ) : (
              <PageState title="巡检记录加载失败" retry={() => void query.refetch()} />
            )
          ) : (
            <>
              <DataTable
                mobileSummary={["room", "status", "moduleCodes", "creator", "updatedAt", "findings"]}
                className="inspection-table"
                resizeKey="inspection-records"
                columns={[
                  { title: "饲养间", dataIndex: "roomName", key: "room", sorter: true },
                  {
                    title: "评估模块",
                    dataIndex: "moduleCodes",
                    render: (codes: InspectionModuleCode[]) => codes.map(moduleLabel).join("、"),
                  },
                  {
                    title: "状态",
                    dataIndex: "status",
                    key: "status",
                    sorter: true,
                    render: (value: string) =>
                      isMobile ? (
                        <MobileTag color={value === "draft" ? "warning" : "success"}>
                          {value === "draft" ? "草稿" : "已提交"}
                        </MobileTag>
                      ) : (
                        <Tag color={value === "draft" ? "gold" : "green"}>{value === "draft" ? "草稿" : "已提交"}</Tag>
                      ),
                  },
                  { title: "巡检人", dataIndex: "createdByName", key: "creator", sorter: true },
                  { title: "更新时间", dataIndex: "updatedAt", key: "updatedAt", sorter: true, render: formatDate },
                  { title: "异常", key: "findings", render: (_, item) => `${item.findingSummary?.total || 0} 项` },
                  {
                    title: "操作",
                    key: "actions",
                    fixed: "right",
                    width: 256,
                    render: (_, item) => (
                      <RowActions
                        ariaLabel={`${item.roomName}巡检记录更多操作`}
                        lowFrequencyActions={[
                          {
                            icon: <ActionIcon name="download" />,
                            key: `export-${item.id}`,
                            label: pdf.pendingId === item.id ? "正在导出 PDF…" : "导出 PDF",
                            disabled: retained.blocked || Boolean(pdf.pendingId),
                            onClick: () => void pdf.download(item.id),
                          },
                        ]}
                      >
                        <Button disabled={retained.blocked} onClick={() => setSelectedId(item.id)}>
                          详情
                        </Button>
                        {item.status === "draft" && item.createdBy === user.id ? (
                          <Button
                            disabled={retained.blocked}
                            onClick={() => {
                              setResumeInspectionId(item.id);
                              enterInspection();
                            }}
                          >
                            继续编辑
                          </Button>
                        ) : null}
                      </RowActions>
                    ),
                  },
                ]}
                dataSource={items}
                locale={{ emptyText: <Blank description="暂无巡检记录" /> }}
                pagination={false}
                rowKey="id"
                scroll={{ x: 920 }}
                onChange={(_, __, sorter) => {
                  const result = Array.isArray(sorter) ? sorter[0] : sorter;
                  const key = String(result?.columnKey || "");
                  if (key && result?.order) updateSort(key, result.order === "ascend" ? "asc" : "desc");
                }}
              />
              <Pager
                onPage={(next) => setOffset((next - 1) * page.limit)}
                page={current}
                pageSize={page.limit}
                pages={Math.max(Math.ceil(page.total / page.limit), 1)}
                total={page.total}
              />
            </>
          )}
        </Panel>
      </MobilePage>
      <ModalPresence>
        {selectedId ? (
          <InspectionDetailDialog key={selectedId} id={selectedId} onClose={() => setSelectedId("")} />
        ) : null}
      </ModalPresence>
    </>
  );
}
