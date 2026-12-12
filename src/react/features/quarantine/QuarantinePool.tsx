import { QuarantineList } from "./QuarantineLayout";
import { CellText } from "../../components/ui/CellText";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";
import { CommandBar, HelpPopover } from "../../components/ui";
import { EmptyState } from "../../components/ui/EmptyState";
import { useSelectionScope } from "../../hooks/useSelectionScope";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import type { ColumnType } from "antd/es/table";
import { SelectionCheckbox } from "../../components/ui/SelectionCheckbox";
import { DateInput } from "../../components/ui/DateInput";
import { useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, DatePicker, Space, Tag } from "antd";
import dayjs from "dayjs";
import { speciesLabel } from "../../../domain/intake";
import type { QuarantineIntakeSource, QuarantineSource } from "../../../contracts/quarantine";
import { queryKeys } from "../../api/queryKeys";
import { useRetainedListData } from "../../hooks/useRetainedListData";
import { useWorkspaceListScroll, useWorkspaceMemory } from "../../state/workspaceMemory";
import { quarantineSourcesPath, useQuarantineSources } from "../../api/quarantine";
import { intakeSource, quarantineReceiptDate, quarantineStatusColor } from "./shared";

const optionalColumns = { supplier: "供应商", strain: "品系", species: "种类", pi: "课题组" };

export function QuarantinePool({
  onCreate,
  onNew,
  onOpen,
}: {
  onCreate: (sources: QuarantineSource[]) => void;
  onNew: () => void;
  onOpen: (id: string) => void;
}) {
  const isMobile = useIsMobileLayout();
  const [from, setFrom] = useWorkspaceMemory("quarantine-pool:from", "");
  const [to, setTo] = useWorkspaceMemory("quarantine-pool:to", "");
  const [state, setState] = useWorkspaceMemory("quarantine-pool:state", "pending");
  const [page, setPage] = useWorkspaceMemory("quarantine-pool:page", 1);
  const [selected, setSelected] = useState<QuarantineIntakeSource[]>([]);
  const query = useQuarantineSources(from, to, page, true, state);
  const retained = useRetainedListData(
    query,
    [...queryKeys.quarantine, quarantineSourcesPath(from, to, page, state)],
    "quarantine-sources",
  );
  useSelectionScope(JSON.stringify([from, to, state]), () => setSelected([]), selected.length > 0);
  useWorkspaceListScroll(
    "quarantine-pool",
    page,
    setPage,
    retained.blocked || query.isFetching ? undefined : query.data?.page,
    queryKeys.quarantine,
  );
  const isDisabled = (row: QuarantineIntakeSource) => retained.blocked || row.quarantineStatus !== "待检疫";
  const visible = retained.data?.items ?? [];
  const eligible = visible.filter((row) => !isDisabled(row));
  const selectedIds = new Set(selected.map((item) => item.id));
  const count = eligible.filter((row) => selectedIds.has(row.id)).length;
  function toggleRows(rows: QuarantineIntakeSource[], checked: boolean) {
    if (retained.blocked) return;
    setSelected((previous) => {
      const byId = new Map(previous.map((row) => [row.id, row]));
      for (const row of rows) {
        if (isDisabled(row)) continue;
        if (checked) byId.set(row.id, row);
        else byId.delete(row.id);
      }
      return Array.from(byId.values());
    });
  }
  const selection: ColumnType<QuarantineIntakeSource> = {
    key: "selection",
    title: (
      <SelectionCheckbox
        aria-label="全选当前页待检疫动物"
        checked={count > 0 && count === eligible.length}
        disabled={!eligible.length}
        indeterminate={count > 0 && count < eligible.length}
        onChange={(checked) => toggleRows(eligible, checked)}
      />
    ),
    render: (_, row) => (
      <SelectionCheckbox
        aria-label={`选择${row.batchNo || row.id}`}
        checked={selectedIds.has(row.id)}
        disabled={isDisabled(row)}
        onChange={(checked) => toggleRows([row], checked)}
      />
    ),
  };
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
              <HelpPopover label="检疫批次说明">登记覆盖来源、跟踪检测进展并确认整批检疫完成。</HelpPopover>
            )}
            <Space size={4}>
              {!isMobile && retained.data && (
                <Tag>
                  {retained.retained ? "上次结果" : ""}共 {retained.data.page.total} 条
                </Tag>
              )}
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
              className="quarantine-filter-wide quarantine-pool-range"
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
            {isMobile ? (
              <>
                <div>
                  <span>接收起始日期</span>
                  <DateInput
                    label="检疫池接收起始日期"
                    value={from}
                    max={to}
                    onChange={(v) => {
                      setFrom(v);
                      setPage(1);
                    }}
                  />
                </div>
                <div>
                  <span>接收结束日期</span>
                  <DateInput
                    label="检疫池接收结束日期"
                    value={to}
                    min={from}
                    onChange={(v) => {
                      setTo(v);
                      setPage(1);
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                <DatePicker
                  aria-label="检疫池接收起始日期"
                  placeholder="接收起始日期"
                  maxDate={to ? dayjs(to) : undefined}
                  value={from ? dayjs(from) : null}
                  onChange={(v) => {
                    setFrom(v?.format("YYYY-MM-DD") ?? "");
                    setPage(1);
                  }}
                />
                <DatePicker
                  aria-label="检疫池接收结束日期"
                  placeholder="接收结束日期"
                  minDate={from ? dayjs(from) : undefined}
                  value={to ? dayjs(to) : null}
                  onChange={(v) => {
                    setTo(v?.format("YYYY-MM-DD") ?? "");
                    setPage(1);
                  }}
                />
              </>
            )}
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
      {retained.loading ? (
        <PageSkeleton embedded label="待检疫列表" variant="table" />
      ) : retained.data ? (
        <QuarantineList<QuarantineIntakeSource>
          listKey="quarantine-pool"
          label="待检疫动物列表"
          optionalColumns={optionalColumns}
          refreshing={query.isFetching}
          hint="勾选待检疫的到货批次，可跨页选择"
          scope={
            !retained.blocked && (
              <span role="status">
                本页已选 {count}/{eligible.length} 条可选记录
              </span>
            )
          }
          applied={{
            state: {
              label: "范围",
              value: state === "all" ? "全部已接收动物" : "",
              clear: () => {
                setState("pending");
                setPage(1);
              },
            },
            receiptDate: {
              label: "接收日期",
              value: from || to ? `${from || "不限"} 至 ${to || "不限"}` : "",
              clear: () => {
                setFrom("");
                setTo("");
                setPage(1);
              },
            },
          }}
          mobileSummary={["batchNo", "state", "receiptDate", "quantity", "pi", "batches"]}
          rowKey="id"
          size="small"
          aria-busy={query.isFetching}
          dataSource={visible}
          locale={{
            emptyText: <EmptyState title="暂无匹配的已接收动物" detail="可调整接收日期或检疫范围筛选后重新查看。" />,
          }}
          scroll={{ x: 900 }}
          rowSelection={
            isMobile
              ? undefined
              : {
                  selectedRowKeys: selected.map((s) => s.id),
                  columnWidth: 48,
                  fixed: true,
                  preserveSelectedRowKeys: true,
                  onChange: (_, rows) => setSelected(rows),
                  getTitleCheckboxProps: () => ({ "aria-label": "全选当前页待检疫动物" }),
                  getCheckboxProps: (s) => ({ disabled: isDisabled(s), "aria-label": `选择${s.batchNo || s.id}` }),
                }
          }
          pagination={{
            current: retained.data ? Math.floor(retained.data.page.offset / retained.data.page.limit) + 1 : page,
            pageSize: retained.data?.page.limit || 30,
            total: retained.data?.page.total,
            showSizeChanger: false,
            onChange: setPage,
          }}
          columns={[
            ...(isMobile ? [selection] : []),
            {
              title: "接收日期",
              key: "receiptDate",
              width: 144,
              minWidth: 112,
              render: (_, item) => quarantineReceiptDate(item.receiptDate ?? item.intakeDate, item.receiptDateSource),
            },
            {
              title: "到货批次",
              dataIndex: "batchNo",
              width: 168,
              render: (value: string) =>
                isMobile ? value : <CellText text={value || "—"} copyable={Boolean(value)} />,
            },
            {
              title: "检疫状态",
              key: "state",
              width: 104,
              minWidth: 96,
              render: (_, s) => <Tag color={quarantineStatusColor(s.quarantineStatus)}>{s.quarantineStatus}</Tag>,
            },
            {
              title: "数量",
              dataIndex: "quantity",
              width: 72,
              align: "right",
              render: (value: number | null) => value ?? "—",
            },
            { title: "种类", key: "species", width: 80, render: (_, s) => speciesLabel(s.species) || "—" },
            {
              title: "品系",
              key: "strain",
              width: 104,
              render: (_, s) =>
                isMobile ? s.strainStandard || s.strainRaw : <CellText text={s.strainStandard || s.strainRaw || "—"} />,
            },
            {
              title: "课题组",
              dataIndex: "pi",
              width: 128,
              render: (value: string) =>
                isMobile ? formatPersonNames(value) : <CellText text={formatPersonNames(value) || "—"} />,
            },
            {
              title: "供应商",
              dataIndex: "supplier",
              width: 144,
              render: (value: string) => (isMobile ? value : <CellText text={value || "—"} />),
            },
            {
              title: "关联检疫批次",
              key: "batches",
              width: 152,
              minWidth: 128,
              render: (_, s) =>
                s.quarantineBatches?.length ? (
                  <Space wrap>
                    {s.quarantineBatches?.map((b) => (
                      <Button
                        key={b.id}
                        size="small"
                        className="quarantine-batch-link"
                        disabled={retained.blocked}
                        onClick={() => onOpen(b.id)}
                      >
                        {b.name}
                      </Button>
                    ))}
                  </Space>
                ) : (
                  "—"
                ),
            },
          ]}
        />
      ) : null}
    </>
  );
}
