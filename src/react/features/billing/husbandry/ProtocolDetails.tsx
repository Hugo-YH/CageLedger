import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Card, Flex, Table, Typography, type TableProps, type TableRef } from "antd";
import type { PrincipalCages, ProtocolCages, RoomCages } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { TrendCard } from "./HusbandryPlots";
import { AreaTag, CageShare } from "./RoomUsage";
import type { TrendChart } from "./TrendPlot";
import { type BalanceUnit, count, dailyRows, roomArea } from "./model";

type DetailProps = ComponentProps<typeof TrendCard> & { selected: PrincipalCages; protocol: ProtocolCages };

const cells = { body: { cell: "husbandry-cell" }, header: { cell: "husbandry-cell" } };

function RoomName({ room }: { room: RoomCages }) {
  return (
    <span className="husbandry-location">
      <AreaTag area={roomArea(room)} />
      <span>{room.displayName ?? room.name}</span>
    </span>
  );
}

function RoomBreakdown({ rooms }: { rooms: RoomCages[] }) {
  const mobile = useIsMobileLayout();
  const columns: TableProps<RoomCages>["columns"] = [
    { title: "饲养间", key: "room", render: (_, room) => <RoomName room={room} /> },
    { title: mobile ? "月初" : "月初（笼）", dataIndex: "opening", width: "15%", align: "right", render: count },
    { title: mobile ? "日均" : "日均（笼）", dataIndex: "average", width: "15%", align: "right", render: count },
    { title: mobile ? "月末" : "月末（笼）", dataIndex: "closing", width: "15%", align: "right", render: count },
    {
      title: mobile ? "占比" : "笼日占比",
      dataIndex: "share",
      width: "22%",
      align: "right",
      render: (share: number | null) => <CageShare share={share} />,
    },
  ];
  return (
    <Card size="small">
      <Flex gap="small" align="center" wrap className="husbandry-heading">
        <Typography.Text strong className="husbandry-title">
          饲养间分布
        </Typography.Text>
        <Typography.Text type="secondary" className="husbandry-note">
          按笼统计，占比按本伦理总笼日计算
        </Typography.Text>
      </Flex>
      <Table<RoomCages>
        aria-label="饲养间分布"
        className="husbandry-detail-table"
        classNames={cells}
        size="small"
        tableLayout="fixed"
        rowKey="id"
        columns={columns}
        dataSource={rooms}
        pagination={false}
      />
    </Card>
  );
}

type DailyRow = ReturnType<typeof dailyRows>[number];

function DailyTable({
  protocol,
  month,
  chart,
  locate,
}: {
  protocol: ProtocolCages;
  month: number;
  chart?: TrendChart;
  locate: () => void;
}) {
  const table = useRef<TableRef>(null);
  const mobile = useIsMobileLayout();
  const rows = dailyRows(protocol);
  useEffect(() => {
    if (!chart) return;
    // A tooltip only moves the highlight. Keep the table, focus and chart
    // mounted, and scroll just the table body when the highlighted day changes.
    let current: HTMLElement | undefined;
    function clear() {
      current?.classList.remove("husbandry-current");
      current = undefined;
    }
    function highlight(event: { data?: { data?: { x?: string } } }) {
      const day = Number(event.data?.data?.x);
      if (!Number.isInteger(day) || day < 1 || day > protocol.days.length) return;
      const row = table.current?.nativeElement.querySelector<HTMLElement>(`tr[data-row-key="${day}"]`);
      if (!row || row === current) return;
      clear();
      current = row;
      row.classList.add("husbandry-current");
      table.current?.scrollTo({ top: Math.max(0, row.offsetTop - row.offsetHeight * 3) });
    }
    chart.on("tooltip:show", highlight);
    chart.on("tooltip:hide", clear);
    return () => {
      chart.off("tooltip:show", highlight);
      chart.off("tooltip:hide", clear);
      clear();
    };
  }, [chart, protocol]);

  function showDate(day: number) {
    locate();
    chart?.emit("tooltip:show", { data: { data: { x: String(day) } } });
  }

  const columns: TableProps<DailyRow>["columns"] = [
    {
      title: "日期",
      dataIndex: "day",
      width: mobile ? "20%" : "24%",
      render: (day: number) => {
        const date = month + "月" + day + "日";
        const label = mobile ? month + "/" + day : date;
        return chart ? (
          <Button type="link" className="husbandry-day" aria-label={"定位到" + date} onClick={() => showDate(day)}>
            {label}
          </Button>
        ) : (
          label
        );
      },
    },
    { title: mobile ? "在养笼数" : "在养（笼）", dataIndex: "cages", align: "right", render: count },
    { title: mobile ? "在养只数" : "在养（只）", dataIndex: "animals", align: "right", render: count },
    {
      title: mobile ? "新增只数" : "新增（只）",
      dataIndex: "added",
      align: "right",
      render: (value: number | null) => <span className={value ? "husbandry-added" : undefined}>{count(value)}</span>,
    },
    {
      title: mobile ? "减少只数" : "减少（只）",
      dataIndex: "removed",
      align: "right",
      render: (value: number | null) => <span className={value ? "husbandry-removed" : undefined}>{count(value)}</span>,
    },
  ];
  return (
    <Table<DailyRow>
      ref={table}
      aria-label="每日数量明细"
      size="small"
      className="husbandry-detail-table husbandry-daily"
      classNames={cells}
      tableLayout="fixed"
      scroll={{ y: 320 }}
      rowKey="day"
      columns={columns}
      dataSource={rows}
      pagination={false}
    />
  );
}

export function ProtocolDetails(props: DetailProps) {
  const { report, protocol, unit } = props;
  const [ready, setReady] = useState<{ unit: BalanceUnit; chart: TrendChart }>();
  const onChart = useCallback((instance: TrendChart) => setReady({ unit, chart: instance }), [unit]);
  const chart = ready?.unit === unit ? ready.chart : undefined;
  const top = useRef<HTMLDivElement>(null);
  const { rooms } = protocol;
  return (
    <>
      <div className="husbandry-detail-chart" ref={top}>
        <TrendCard {...props} onChart={onChart} />
      </div>
      {rooms.length > 1 && <RoomBreakdown rooms={rooms} />}
      <Card size="small">
        <Flex gap="small" align="center" justify="space-between" wrap className="husbandry-heading">
          <Flex gap="small" align="center" wrap>
            <Typography.Text strong className="husbandry-title">
              每日数量明细
            </Typography.Text>
            {chart && (
              <Typography.Text type="secondary" className="husbandry-note">
                点日期查看图中对应数据
              </Typography.Text>
            )}
          </Flex>
          {rooms.length === 1 && (
            <Flex align="center" gap="small" wrap className="husbandry-only-room">
              <RoomName room={rooms[0]} />
              <Typography.Text type="secondary">月末 {count(rooms[0].closing)} 笼</Typography.Text>
            </Flex>
          )}
        </Flex>
        <DailyTable
          key={unit}
          protocol={protocol}
          month={Number(report.period.slice(-2))}
          chart={chart}
          locate={() => top.current?.scrollIntoView({ block: "end" })}
        />
      </Card>
    </>
  );
}
