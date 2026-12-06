import type { BarConfig } from "@ant-design/plots/es/components/bar";
import { Collapse, Empty, Flex, Segmented, Skeleton, Typography, theme } from "antd";
import { lazy, memo, Suspense, useMemo, useState } from "react";

import type { IntakeStatisticsDay } from "../../../../domain/intakeStatistics";

const LazyBar = lazy(() => import("@ant-design/plots/es/components/bar"));
const RoomBar = memo(function RoomBar(config: BarConfig) {
  return <LazyBar {...config} />;
});

type Metric = "cages" | "housingAnimals";

export function IntakeRoomComparison({ days }: { days: IntakeStatisticsDay[] }) {
  if (!days.some((day) => day.rooms.length)) return null;
  return <Collapse items={[{ key: "rooms", label: "按饲养间比较", children: <RoomComparison days={days} /> }]} />;
}

function RoomComparison({ days }: { days: IntakeStatisticsDay[] }) {
  const { token } = theme.useToken();
  const [metric, setMetric] = useState<Metric>("cages");
  const unit = metric === "cages" ? "笼" : "只";
  const label = metric === "cages" ? "饲养笼数" : "饲养动物数";
  const rows = useMemo(() => {
    const byRoom = new Map<string, { name: string; count: number; pending: number; batches: number }>();
    for (const day of days) {
      for (const room of day.rooms) {
        const row = byRoom.get(room.name) ?? { name: room.name, count: 0, pending: 0, batches: 0 };
        row.count += room[metric];
        row.pending += metric === "cages" ? room.unknownCages : room.unknownHousingAnimals;
        row.batches += room.batches;
        byRoom.set(row.name, row);
      }
    }
    return [...byRoom.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
  }, [days, metric]);
  const known = useMemo(() => rows.filter((row) => row.pending < row.batches), [rows]);
  const height = Math.max(168, known.length * 32 + 48);
  return (
    <Flex vertical align="stretch" gap="small">
      <Segmented<Metric>
        aria-label="饲养间统计指标"
        value={metric}
        onChange={setMetric}
        options={[
          { label: "笼数", value: "cages" },
          { label: "动物数", value: "housingAnimals" },
        ]}
      />
      {known.length ? (
        <div className="intake-room-comparison-chart" aria-hidden="true">
          <Suspense fallback={<Skeleton active title={false} paragraph={{ rows: 3 }} />}>
            <RoomBar
              data={known}
              xField="name"
              yField="count"
              height={height}
              legend={false}
              animate={false}
              style={{ fill: token.colorPrimary }}
              scale={{ y: { nice: true } }}
              theme={{
                axis: { labelFill: token.colorTextSecondary, labelOpacity: 1, labelFontSize: token.fontSizeSM },
              }}
              axis={{ x: { title: false, labelAutoHide: false }, y: { title: false } }}
              tooltip={{ title: "name", items: [{ field: "count", name: `已知${label}` }] }}
            />
          </Suspense>
        </div>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`暂无已确认${label}`} />
      )}
      <ul className="intake-statistics-people" aria-label={`各饲养间${label}`}>
        {rows.map(({ name, count, pending, batches }) => (
          <li key={name}>
            <Typography.Text>{name}</Typography.Text>
            <Typography.Text type="secondary">
              {pending === batches ? "待确认" : `${count} ${unit}`}
              {pending ? ` · ${pending} 批待确认` : ""}
            </Typography.Text>
          </li>
        ))}
      </ul>
    </Flex>
  );
}
