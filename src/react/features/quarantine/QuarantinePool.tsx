import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";
import { CommandBar, HelpPopover, ListRefreshStatus } from "../../components/ui";
import { EmptyState } from "../../components/ui/EmptyState";
import { useSelectionScope } from "../../hooks/useSelectionScope";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useState } from "react";
import { Alert, Button, DatePicker, Space, Table, Tag } from "antd";
import { ExclamationCircleOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { speciesLabel } from "../../../domain/intake";
import type { QuarantineIntakeSource, QuarantineSource } from "../../../contracts/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { quarantineSourcesPath, useQuarantineSources } from "../../api/quarantine";
import { intakeSource, quarantineReceiptDate, quarantineStatusColor } from "./shared";

export function QuarantinePool({
  onCreate,
  onNew,
  onOpen,
}: {
  onCreate: (sources: QuarantineSource[]) => void;
  onNew: () => void;
  onOpen: (id: string) => void;
}) {
  const isMobile = useMediaQuery("(width < 768px)");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [state, setState] = useState("pending");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<QuarantineIntakeSource[]>([]);
  const query = useQuarantineSources(from, to, page, true, state);
  const retained = useRetainedListData(
    query,
    [...queryKeys.quarantine, quarantineSourcesPath(from, to, page, state)],
    "quarantine-sources",
  );
  useSelectionScope(JSON.stringify([from, to, state]), () => setSelected([]), selected.length > 0);
  return (
    <>
      <CommandBar
        title="检疫批次"
        responsiveActions={[]}
        ariaLabel="待检疫列表操作"
        sticky="selection"
        context={
          <>
            {!isMobile && (
              <HelpPopover label="检疫批次说明" icon={<ExclamationCircleOutlined aria-hidden="true" />}>
                登记覆盖来源、跟踪检测进展并确认整批检疫完成。
              </HelpPopover>
            )}
            <Space size={4}>
              {!isMobile && <span>待检疫动物</span>}
              <HelpPopover label="待检疫动物说明">
                日期按最早实际接收记录筛选，无实收日期的旧记录会注明。勾选覆盖动物建立检疫批次，再登记实际抽样；确认完成后，未直接采样的覆盖动物也统一标记已检疫。
              </HelpPopover>
            </Space>
          </>
        }
        selection={{ count: selected.length, onClear: () => setSelected([]) }}
        filters={
          <div className="quarantine-filter-grid">
            <Select
              aria-label="检疫池范围"
              className="quarantine-filter-wide"
              value={state}
              options={[
                { value: "pending", label: "待检疫" },
                { value: "all", label: "全部已接收动物" },
              ]}
              onChange={(v) => {
                setState(v);
                setPage(1);
              }}
            />
            <DatePicker
              aria-label="检疫池接收起始日期"
              placeholder={isMobile ? "接收起始日期" : undefined}
              value={from ? dayjs(from) : null}
              onChange={(v) => {
                setFrom(v?.format("YYYY-MM-DD") ?? "");
                setPage(1);
              }}
            />
            <DatePicker
              aria-label="检疫池接收结束日期"
              placeholder={isMobile ? "接收结束日期" : undefined}
              value={to ? dayjs(to) : null}
              onChange={(v) => {
                setTo(v?.format("YYYY-MM-DD") ?? "");
                setPage(1);
              }}
            />
          </div>
        }
        lowFrequencyActions={
          selected.length > 0
            ? [
                {
                  icon: <ActionIcon name="create" />,
                  key: "new-empty-batch",
                  label: "新建空白检疫批次",
                  onClick: onNew,
                },
              ]
            : undefined
        }
        primaryAction={
          selected.length > 0 ? (
            <Button
              icon={<ActionIcon name="create" />}
              type="primary"
              disabled={retained.blocked}
              onClick={() => onCreate(selected.map(intakeSource))}
            >
              用所选动物新建检疫批次（{selected.length}）
            </Button>
          ) : (
            <Button icon={<ActionIcon name="create" />} type="primary" onClick={onNew}>
              新建检疫批次
            </Button>
          )
        }
      />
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
      <ListRefreshStatus active={query.isFetching && !query.isPending} />
      {retained.loading ? (
        <PageSkeleton embedded label="待检疫列表" variant="table" />
      ) : retained.data ? (
        <Table<QuarantineIntakeSource>
          rowKey="id"
          size="small"
          aria-busy={query.isFetching}
          dataSource={retained.data?.items ?? []}
          locale={{
            emptyText: <EmptyState title="暂无匹配的已接收动物" detail="可调整接收日期或检疫范围筛选后重新查看。" />,
          }}
          scroll={{ x: 900 }}
          rowSelection={{
            selectedRowKeys: selected.map((s) => s.id),
            preserveSelectedRowKeys: true,
            onChange: (_, rows) => setSelected(rows),
            getCheckboxProps: (s) => ({ disabled: retained.blocked || s.quarantineStatus !== "待检疫" }),
          }}
          pagination={{
            current: retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page,
            pageSize: retained.data?.page.limit || 30,
            total: retained.data?.page.total,
            showSizeChanger: false,
            onChange: setPage,
          }}
          columns={[
            {
              title: "接收日期",
              render: (_, item) => quarantineReceiptDate(item.receiptDate ?? item.intakeDate, item.receiptDateSource),
            },
            { title: "到货批次", dataIndex: "batchNo" },
            { title: "供应商", dataIndex: "supplier" },
            { title: "品系", render: (_, s) => s.strainStandard || s.strainRaw || "—" },
            { title: "种类", render: (_, s) => speciesLabel(s.species) || "—" },
            { title: "数量", dataIndex: "quantity" },
            { title: "课题组", dataIndex: "pi", render: (value: string) => formatPersonNames(value) },
            {
              title: "检疫状态",
              render: (_, s) => <Tag color={quarantineStatusColor(s.quarantineStatus)}>{s.quarantineStatus}</Tag>,
            },
            {
              title: "关联检疫批次",
              render: (_, s) => (
                <Space wrap>
                  {s.quarantineBatches?.map((b) => (
                    <Button key={b.id} disabled={retained.blocked} onClick={() => onOpen(b.id)}>
                      {b.name}
                    </Button>
                  ))}
                </Space>
              ),
            },
          ]}
        />
      ) : null}
    </>
  );
}
