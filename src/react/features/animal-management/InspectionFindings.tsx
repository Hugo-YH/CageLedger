import { ActionIcon } from "../../components/ui/ActionIcon";
import { useState } from "react";
import { ResponsiveSelector as Selector } from "../../components/ui/ResponsiveSelector";
import { Card as MobileCard, Empty as MobileEmpty, List as MobileList, Tag as MobileTag } from "antd-mobile";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Card, Empty, Segmented, Tag } from "antd";
import type { InspectionFindingSummary } from "../../api/contracts";
import { useAnimalFindings } from "../../api/animalManagement";
import { PageSkeleton, PageState, Pager, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { MobilePage } from "../../components/ui/MobilePage";
import { CellText } from "../../components/ui/CellText";
import { ListViewControls } from "../../components/ui/ListViewControls";
import { useListPresentation } from "../../components/ui/useListPresentation";
import { DataTable, ListRefreshStatus, ModalPresence } from "../../components/ui";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import type { WorkspaceView } from "../../state/ui";
import { FindingDialog } from "./InspectionFindingDialog";
import { FINDING_STATUS_LABELS, findingLocation, MODULE_LABELS } from "./model";
import { InspectionListError } from "./InspectionListError";
import { useListPageSize } from "../../hooks/useListPageSize";
import { findingStatusColor } from "./inspectionListFormatting";

const optionalColumns = { animalIdentifier: "动物标识", moduleCode: "评估模块", responsibleName: "责任人" };

export function InspectionFindings({ navigate }: { navigate: (view: WorkspaceView) => void }) {
  const isMobile = useIsMobileLayout();
  const [pageSize] = useListPageSize();
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState("");
  const applied = { status: status ? [status] : [] };
  const presentation = useListPresentation("inspection-findings", optionalColumns, applied);
  const [selected, setSelected] = useState<InspectionFindingSummary | null>(null);
  const params = { limit: pageSize, offset, status };
  const query = useAnimalFindings(params);
  const retained = useRetainedListData(query, queryKeys.animalFindings(params), "inspection-findings");
  const page = retained.data?.page || { offset: 0, limit: pageSize, total: 0 };
  const current = Math.floor(page.offset / page.limit) + 1;
  const refreshStatus = <ListRefreshStatus active={query.isFetching} />;
  const feedback =
    query.isError && retained.data ? (
      <InspectionListError refreshing={query.isFetching} retry={() => void query.refetch()} />
    ) : null;
  const statuses = Object.entries(FINDING_STATUS_LABELS).map(([value, label]) => ({ value, label }));
  function changeStatus(value?: string) {
    setStatus(value || "");
    setOffset(0);
  }
  const filters = isMobile ? (
    <Selector
      aria-label="处置状态"
      columns={3}
      value={[status]}
      options={[{ label: "全部状态", value: "" }, ...statuses]}
      onChange={([value]) => changeStatus(value)}
    />
  ) : (
    <ListViewControls
      filters={applied}
      labels={{ status: "处置状态" }}
      valueLabels={{ status: FINDING_STATUS_LABELS }}
      onFiltersChange={(next) => changeStatus(next.status?.[0])}
      scope={
        <Segmented<string>
          aria-label="处置状态"
          options={[{ label: "全部状态", value: "" }, ...statuses]}
          value={status}
          onChange={changeStatus}
        />
      }
    />
  );
  if (isMobile) {
    const findings = retained.data?.items || [];
    return (
      <>
        <MobilePage
          titleInToolbar
          feature="animal-management"
          onBack={() => navigate("animal-inspection-entry")}
          title="异常处置"
        >
          <WorkspaceToolbar
            title="异常处置"
            ariaLabel="异常处置"
            context={refreshStatus}
            filters={filters}
            actions={
              <Button icon={<ActionIcon name="back" />} onClick={() => navigate("animal-inspection-entry")}>
                返回巡检录入
              </Button>
            }
          />
          {feedback}
          <MobileCard className="inspection-list-panel">
            {!retained.data ? (
              retained.loading ? (
                <PageSkeleton label="异常处置项" variant="table" />
              ) : (
                <PageState title="异常处置项加载失败" retry={() => void query.refetch()} />
              )
            ) : (
              <>
                {findings.length ? (
                  <MobileList>
                    {findings.map((item) => (
                      <MobileList.Item
                        description={
                          <>
                            {findingLocation(item)}
                            {item.animalIdentifier && <div>动物标识 {item.animalIdentifier}</div>}
                            {item.recheckDueAt && <div>复查日期 {item.recheckDueAt}</div>}
                          </>
                        }
                        extra={
                          <Button
                            aria-label={`处置 ${item.roomName} ${item.nodeCode}`}
                            disabled={retained.blocked}
                            onClick={() => setSelected(item)}
                          >
                            处置
                          </Button>
                        }
                        key={item.id}
                      >
                        <MobileTag
                          color={
                            item.status === "resolved" ? "success" : item.status === "pending" ? "warning" : "primary"
                          }
                        >
                          {FINDING_STATUS_LABELS[item.status]}
                        </MobileTag>{" "}
                        {item.roomName} · {item.nodeCode}
                      </MobileList.Item>
                    ))}
                  </MobileList>
                ) : (
                  <MobileEmpty description="当前没有异常处置项" />
                )}
                <Pager
                  presentation={presentation}
                  onPage={(next) => setOffset((next - 1) * page.limit)}
                  page={current}
                  pageSize={page.limit}
                  pages={Math.max(Math.ceil(page.total / page.limit), 1)}
                  total={page.total}
                />
              </>
            )}
          </MobileCard>
        </MobilePage>
        <ModalPresence>
          {selected ? <FindingDialog key={selected.id} finding={selected} onClose={() => setSelected(null)} /> : null}
        </ModalPresence>
      </>
    );
  }
  return (
    <>
      <MobilePage
        title="异常处置"
        onBack={() => navigate("animal-inspection-entry")}
        desktop={{
          className: "workspace-view animal-management-workspace",
          bodyClassName: "workspace-body animal-management-body",
          feature: "animal-management",
        }}
      >
        <WorkspaceToolbar title="异常处置" ariaLabel="异常处置" context={refreshStatus} filters={filters} />
        {feedback}
        <Card className="animal-ant-card inspection-list-panel">
          {!retained.data ? (
            retained.loading ? (
              <PageSkeleton label="异常处置项" variant="table" />
            ) : (
              <PageState title="异常处置项加载失败" retry={() => void query.refetch()} />
            )
          ) : (
            <>
              <DataTable
                className="inspection-table"
                resizeKey="inspection-findings"
                presentation={presentation}
                size={presentation.density}
                tableLayout="fixed"
                columns={[
                  {
                    title: "饲养间",
                    dataIndex: "roomName",
                    width: 120,
                    render: (value: string) => <CellText text={value || "—"} />,
                  },
                  {
                    title: "位置",
                    key: "location",
                    width: 130,
                    render: (_, item) => <CellText text={findingLocation(item) || "—"} />,
                  },
                  {
                    title: "动物标识",
                    dataIndex: "animalIdentifier",
                    width: 106,
                    render: (value?: string) => (
                      <CellText text={value || "—"} copyable={Boolean(value)} copyLabel="复制动物标识" />
                    ),
                  },
                  {
                    title: "评估模块",
                    dataIndex: "moduleCode",
                    width: 100,
                    render: (_, item) => <CellText text={MODULE_LABELS[item.moduleCode] || "—"} />,
                  },
                  {
                    title: "异常项目",
                    dataIndex: "nodeCode",
                    width: 120,
                    render: (value: string) => (
                      <CellText text={value || "—"} copyable={Boolean(value)} copyLabel="复制异常项目编号" />
                    ),
                  },
                  {
                    title: "状态",
                    key: "status",
                    width: 88,
                    minWidth: 88,
                    render: (_, item) => (
                      <Tag color={findingStatusColor(item.status)}>{FINDING_STATUS_LABELS[item.status]}</Tag>
                    ),
                  },
                  {
                    title: "责任人",
                    dataIndex: "responsibleName",
                    width: 84,
                    render: (value: string | undefined) => <CellText text={value || "—"} />,
                  },
                  {
                    title: "复查日期",
                    dataIndex: "recheckDueAt",
                    width: 114,
                    render: (value: string | undefined) => value || "-",
                  },
                  {
                    title: "操作",
                    key: "actions",
                    fixed: "right",
                    width: 80,
                    minWidth: 80,
                    render: (_, item) => (
                      <Button
                        type="primary"
                        size="small"
                        disabled={retained.blocked}
                        onClick={() => {
                          if (!retained.blocked) setSelected(item);
                        }}
                      >
                        处置
                      </Button>
                    ),
                  },
                ]}
                dataSource={retained.data?.items || []}
                locale={{
                  emptyText: (
                    <Empty
                      description={!retained.blocked && status ? "没有符合当前筛选的异常处置项" : "当前没有异常处置项"}
                    />
                  ),
                }}
                pagination={false}
                rowKey="id"
              />
              <Pager
                presentation={presentation}
                onPage={(next) => setOffset((next - 1) * page.limit)}
                page={current}
                pageSize={page.limit}
                pages={Math.max(Math.ceil(page.total / page.limit), 1)}
                total={page.total}
              />
            </>
          )}
        </Card>
      </MobilePage>
      <ModalPresence>
        {selected ? <FindingDialog key={selected.id} finding={selected} onClose={() => setSelected(null)} /> : null}
      </ModalPresence>
    </>
  );
}
