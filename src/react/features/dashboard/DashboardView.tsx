import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ActionIcon } from "../../components/ui/ActionIcon";
import {
  ApartmentOutlined,
  CalendarOutlined,
  CalculatorOutlined,
  InboxOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Skeleton, Statistic, Tag, Typography, theme } from "antd";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { AreaConfig } from "@ant-design/plots/es/components/area";
import type { RoseConfig } from "@ant-design/plots/es/components/rose";

import type { RoomOverview } from "../../api/dashboardOverview";
import type { DashboardOverviewResponse } from "../../api/dashboardOverview";
import { useDashboardOverview } from "../../api/dashboardOverview";
import { formatMoney, PageState } from "../../components/WorkspaceUi";
import { CommandBar, HelpPopover, ListRefreshStatus } from "../../components/ui";
import {
  Button as MobileButton,
  Card as MobileCard,
  List,
  Skeleton as MobileSkeleton,
  Tabs,
  Tag as MobileTag,
} from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import type { WorkspaceView } from "../../state/ui";
import { useViewVisibility } from "../../state/systemFeatureVisibility";
import { APP_VERSION } from "../../version";
import { DashboardChartState } from "./DashboardChartState";
import { DashboardSkeleton } from "./DashboardSkeleton";
import { PiFeeSummary } from "./PiFeeSummary";

// @ant-design/plots 体积较大，拆为独立懒加载块：仅图表卡实际渲染时下载。
const LazyAreaChart = lazy(() => import("@ant-design/plots/es/components/area"));
const LazyRoseChart = lazy(() => import("@ant-design/plots/es/components/rose"));

function usePlotMotion<Config extends AreaConfig | RoseConfig>(config: Config) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // The plots adaptor passes top-level mark options through to G2 marks.
  return reducedMotion ? { ...config, animate: false } : config;
}

// Named wrappers keep React's dev JSX name inspection from resolving lazy plots.
const AreaChart = memo(function AreaChart(config: AreaConfig) {
  return <LazyAreaChart {...usePlotMotion(config)} />;
});
const RoseChart = memo(function RoseChart(config: RoseConfig) {
  return <LazyRoseChart {...usePlotMotion(config)} />;
});

function ChartPlaceholder({ height }: { height: number }) {
  const mobile = useIsMobileLayout();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  return (
    <div
      role="status"
      aria-label="正在加载图表"
      aria-busy="true"
      className="ant-dashboard-chart-loading"
      style={{ height }}
    >
      {mobile ? (
        <MobileSkeleton.Paragraph animated={!reducedMotion} lineCount={3} />
      ) : (
        <Skeleton active={!reducedMotion} paragraph={{ rows: 3, width: "100%" }} title={false} />
      )}
    </div>
  );
}

/** Loads the chart runtime only after its card enters the viewport. */
function DeferredChart({ height, children }: { height: number; children: ReactNode }) {
  const targetRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const target = targetRef.current;
    if (!target || typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setIsVisible(true);
        observer.disconnect();
      },
      { threshold: 0.01 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={targetRef}>
      {isVisible ? (
        <Suspense fallback={<ChartPlaceholder height={height} />}>{children}</Suspense>
      ) : (
        <ChartPlaceholder height={height} />
      )}
    </div>
  );
}

const ROOM_PALETTE = ["#3872ff", "#52c41a", "#faad14", "#eb2f96", "#722ed1", "#13c2c2", "#fa541c"];

type RoomAreaDatum = { day: string; cages: number; roomName?: string };
type DashboardChartTheme = ReturnType<typeof createDashboardChartTheme>;

function createDashboardChartTheme(colorText: string, colorTextSecondary: string, fontSizeSM: number) {
  return {
    axis: {
      labelFill: colorTextSecondary,
      labelOpacity: 1,
      labelFontSize: fontSizeSM,
      tickStroke: colorTextSecondary,
      tickOpacity: 1,
      gridStroke: colorText,
    },
    label: {
      fill: colorText,
      fillOpacity: 1,
      fontSize: fontSizeSM,
      connectorStroke: colorTextSecondary,
      connectorStrokeOpacity: 1,
    },
    legendCategory: { itemLabelFill: colorText, itemLabelFillOpacity: 1, itemLabelFontSize: fontSizeSM },
  };
}

function hexToRgba(hex: string, alpha: number) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

export function DashboardView({ navigate }: { navigate: (view: WorkspaceView) => void }) {
  const [month, setMonth] = useState<string | undefined>(undefined);
  const [displayedMonth, setDisplayedMonth] = useState<string | undefined>(undefined);
  const overview = useDashboardOverview(month);
  // Retain the displayed query in the cache while another month loads or fails.
  // The disabled observer does not request data or store a second local copy.
  const displayed = useDashboardOverview(displayedMonth, false);
  useEffect(() => {
    if (overview.isSuccess) setDisplayedMonth(month);
  }, [month, overview.isSuccess]);
  const data = overview.data ?? displayed.data;
  if (!data) {
    return overview.isPending ? <DashboardSkeleton /> : <DashboardError retry={() => overview.refetch()} />;
  }
  return (
    <DashboardContent
      data={data}
      month={month}
      onMonthChange={setMonth}
      navigate={navigate}
      refreshing={overview.isFetching}
      failed={overview.isError}
      retry={() => void overview.refetch()}
    />
  );
}

function DashboardContent({
  data,
  month,
  onMonthChange,
  navigate,
  refreshing,
  failed,
  retry,
}: {
  data: DashboardOverviewResponse;
  month?: string;
  onMonthChange: (month?: string) => void;
  navigate: (view: WorkspaceView) => void;
  refreshing: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const mobile = useIsMobileLayout();
  const { token } = theme.useToken();
  const { colorText, colorTextSecondary, fontSizeSM } = token;
  const chartTheme = useMemo(
    () => createDashboardChartTheme(colorText, colorTextSecondary, fontSizeSM),
    [colorText, colorTextSecondary, fontSizeSM],
  );
  const visible = useViewVisibility();
  const { availableMonths, intake, rooms, pi } = data;
  const currentMonth = data.month === "all" ? "历史合计" : data.month;
  const feedingFeeTotal = data.feedingFeeTotal;
  const feedingFeeValue =
    feedingFeeTotal?.amountState === "ready" && feedingFeeTotal.amount != null
      ? formatMoney(feedingFeeTotal.amount)
      : feedingFeeTotal?.amountState === "error"
        ? "待核查"
        : feedingFeeTotal?.amountState === "pending"
          ? "待核算"
          : "—";
  const tasks = [
    {
      label: "接收批次",
      destination: "待接收批次",
      scope: "按接收日期统计",
      unit: "批",
      ariaLabel: `查看待接收批次，统计期内共记录 ${intake.batches} 批`,
      value: intake.batches,
      view: "intake-batches" as WorkspaceView,
      icon: <InboxOutlined />,
    },
    {
      label: "动物实验项目",
      destination: "已保存数量统计表",
      scope: "按 IACUC 去重",
      unit: "项",
      value: data.quantitySheetIacucCount ?? "—",
      view: "billing-quantity-saved" as WorkspaceView,
      icon: <ApartmentOutlined />,
    },
    {
      label: "饲养费金额",
      destination: "结算列表",
      scope: "按项目负责人汇总",
      value: feedingFeeValue,
      kind: "amount",
      ariaLabel: `查看饲养费金额，${feedingFeeValue}`,
      view: "billing-settlement" as WorkspaceView,
      icon: <CalculatorOutlined />,
    },
  ];

  function taskLabel(task: (typeof tasks)[number]) {
    return (
      task.ariaLabel ??
      (typeof task.value === "number" ? `查看${task.label}，当前 ${task.value} 项` : `查看${task.label}，暂无统计`)
    );
  }
  const monthPicker = (
    <Select
      aria-label="选择统计月份"
      prefix={mobile ? undefined : <CalendarOutlined aria-hidden />}
      options={[
        { value: "all", label: "历史合计" },
        ...availableMonths.map((value) => ({ value, label: `${value.slice(0, 4)} 年 ${value.slice(5)} 月` })),
      ]}
      value={month ?? data.month}
      style={{ width: mobile ? "100%" : 176 }}
      onChange={onMonthChange}
    />
  );
  const period = (
    <div className="dashboard-period">
      <Typography.Text type="secondary">当前统计月份：{currentMonth}</Typography.Text>
      <ListRefreshStatus active={refreshing} />
    </div>
  );
  const trend = (
    <IntakeTrend
      items={intake.trend}
      unit={intake.trendUnit}
      batches={intake.batches}
      animals={intake.animals}
      chartTheme={chartTheme}
    />
  );
  return (
    <section className="workspace-view dashboard-view ant-dashboard-view" data-feature="dashboard">
      <CommandBar
        title="实验动物笼位管理与计费系统"
        description="接收批次按接收日期统计，包含各处理状态。项目数和饲养间笼位来自已保存数量统计表。饲养费按项目负责人汇总。各业务入口沿用对应页面的筛选条件。"
        ariaLabel="运营工作台"
        actions={mobile ? undefined : monthPicker}
        context={
          mobile ? (
            <MobileTag color="primary" fill="outline">
              {APP_VERSION}
            </MobileTag>
          ) : (
            <Tag color="blue">{APP_VERSION}</Tag>
          )
        }
      />
      <div className="workspace-body dashboard-workspace-body ant-dashboard-body">
        {mobile && (
          <div className="ant-dashboard-month-bar">
            {monthPicker}
            {period}
          </div>
        )}
        {failed ? (
          <Alert
            type="error"
            showIcon
            title="运营数据更新失败，暂显示上次结果"
            action={
              <Button icon={<ActionIcon name="refresh" />} loading={refreshing} onClick={retry}>
                重试
              </Button>
            }
          />
        ) : null}
        {mobile ? (
          <>
            <MobileCard title="业务概览" className="dashboard-mobile-tasks">
              <List>
                {tasks.map((task) => {
                  const shown = visible(task.view);
                  const amount = task.kind === "amount";
                  const content = (
                    <span className={`ant-dashboard-task-content${amount ? " is-amount" : ""}`}>
                      <span className="ant-dashboard-task-icon" aria-hidden="true">
                        {task.icon}
                      </span>
                      <span className="ant-dashboard-task-copy">
                        <span className="ant-dashboard-task-heading">{task.label}</span>
                        {amount && <strong className="ant-dashboard-task-amount">{task.value}</strong>}
                        {shown && <small className="ant-dashboard-task-action">{task.destination}</small>}
                      </span>
                      {!amount && <strong>{task.value}</strong>}
                    </span>
                  );
                  return (
                    <List.Item key={task.view}>
                      {shown ? (
                        <MobileButton
                          block
                          fill="none"
                          className="dashboard-mobile-task"
                          aria-label={taskLabel(task)}
                          onClick={() => navigate(task.view)}
                        >
                          {content}
                        </MobileButton>
                      ) : (
                        content
                      )}
                    </List.Item>
                  );
                })}
              </List>
            </MobileCard>
            <MobileCard className="dashboard-mobile-charts">
              <Tabs defaultActiveKey="intake">
                <Tabs.Tab key="intake" title="接收动物">
                  <dl className="dashboard-mobile-counts">
                    <div>
                      <dt>接收批次</dt>
                      <dd>{intake.batches}</dd>
                    </div>
                    <div>
                      <dt>接收只数</dt>
                      <dd>{intake.animals}</dd>
                    </div>
                  </dl>
                  {trend}
                </Tabs.Tab>
                <Tabs.Tab key="strains" title="品系分布">
                  <StrainDistribution items={intake.strains} chartTheme={chartTheme} />
                </Tabs.Tab>
                <Tabs.Tab key="rooms" title="饲养间">
                  <RoomOverviewCard rooms={rooms} chartTheme={chartTheme} />
                </Tabs.Tab>
              </Tabs>
            </MobileCard>
            <MobileCard title="饲养费统计">
              <PiFeeSummary key={data.month} items={pi} />
            </MobileCard>
          </>
        ) : (
          <>
            <Card
              className="ant-dashboard-section"
              classNames={{ body: "dashboard-shortcuts" }}
              size="small"
              title={<SectionTitle>业务概览</SectionTitle>}
              extra={period}
            >
              {tasks.map((task) => {
                const shown = visible(task.view);
                const content = (
                  <>
                    <span className="ant-dashboard-task-heading">
                      <span className="ant-dashboard-task-icon" aria-hidden>
                        {task.icon}
                      </span>
                      <span>{task.label}</span>
                      <small>{task.scope}</small>
                    </span>
                    <strong className={task.kind === "amount" ? "ant-dashboard-task-amount" : undefined}>
                      {task.value}
                      {typeof task.value === "number" && <small>{task.unit}</small>}
                    </strong>
                    <span className="ant-dashboard-task-action">
                      <span>{task.destination}</span>
                      {shown && <RightOutlined aria-hidden />}
                    </span>
                  </>
                );
                return shown ? (
                  <Button
                    key={task.view}
                    aria-label={taskLabel(task)}
                    className="ant-dashboard-task"
                    classNames={{ content: "ant-dashboard-task-content" }}
                    type="text"
                    block
                    onClick={() => navigate(task.view)}
                  >
                    {content}
                  </Button>
                ) : (
                  <div key={task.view} className="ant-dashboard-task is-hidden">
                    <span className="ant-dashboard-task-content">{content}</span>
                  </div>
                );
              })}
            </Card>

            <div className="dashboard-intake-grid">
              <Card className="ant-dashboard-section" size="small" title={<SectionTitle>接收动物统计</SectionTitle>}>
                <div className="dashboard-statistics">
                  <Statistic title="接收只数" value={intake.animals} />
                  <Statistic
                    title={intake.trendUnit === "month" ? "近 6 个月单月峰值（只）" : "单日接收峰值（只）"}
                    value={
                      intake.trend.length && intake.batches
                        ? Math.max(...intake.trend.map((item) => item.animals))
                        : "—"
                    }
                  />
                </div>
                {trend}
              </Card>
              <Card
                className="ant-dashboard-section"
                size="small"
                title={
                  <SectionTitle help="按接收只数统计前 10 个品系，在这些品系中计算占比。前 5 个品系单独显示，其余合并为“其他”。图形半径采用对数刻度，具体占比见标注。">
                    品系分布
                  </SectionTitle>
                }
              >
                <StrainDistribution items={intake.strains} chartTheme={chartTheme} />
              </Card>
            </div>

            <RoomOverviewCard rooms={rooms} chartTheme={chartTheme} />

            <Card
              className="ant-dashboard-section"
              size="small"
              title={
                <SectionTitle help="按项目负责人合并饲养费结算候选，伦理号在各负责人名下去重。存在待核算或待核查的金额时，合计保留对应状态。">
                  饲养费统计
                </SectionTitle>
              }
            >
              <PiFeeSummary key={data.month} items={pi} />
            </Card>
          </>
        )}
      </div>
    </section>
  );
}

function SectionTitle({ children, help }: { children: string; help?: string }) {
  return (
    <div className="dashboard-section-heading">
      <h3>{children}</h3>
      {help && <HelpPopover label={`${children}统计口径`}>{help}</HelpPopover>}
    </div>
  );
}

const IntakeTrend = memo(function IntakeTrend({
  items,
  unit,
  batches,
  animals,
  chartTheme,
}: {
  batches: number;
  animals: number;
  items: Array<{ month?: string; day?: number; batches: number; animals: number }>;
  unit: "day" | "month";
  chartTheme: DashboardChartTheme;
}) {
  const {
    token: { colorPrimary },
  } = theme.useToken();
  const data = useMemo(
    () =>
      items.map((item) => ({
        label: unit === "month" ? item.month || "" : `${item.day ?? 0}日`,
        animals: item.animals,
        batches: item.batches,
      })),
    [items, unit],
  );
  const config = useMemo<AreaConfig>(
    () => ({
      data,
      theme: chartTheme,
      xField: "label",
      yField: "animals",
      height: 180,
      axis: {
        x: { title: false, labelAutoRotate: false, labelFormatter: (value: string) => value.replace("日", "") },
        y: { title: false },
      },
      style: { fill: colorPrimary, fillOpacity: 0.2 },
      line: { style: { stroke: colorPrimary, lineWidth: 2 } },
      tooltip: {
        title: "label",
        items: [
          { field: "animals", name: "接收只数" },
          { field: "batches", name: "接收批次" },
        ],
      },
      scale: { y: { nice: true } },
      legend: false,
    }),
    [data, chartTheme, colorPrimary],
  );
  return (
    <div className="ant-dashboard-trend">
      <DeferredChart height={180}>
        <DashboardChartState
          height={180}
          message={
            !batches && !animals
              ? "当前统计范围暂无接收记录"
              : !data.length
                ? "当前统计范围暂无接收趋势记录"
                : undefined
          }
        >
          <AreaChart {...config} />
        </DashboardChartState>
      </DeferredChart>
      <Typography.Text type="secondary" className="ant-dashboard-trend-caption">
        {batches > 0 && animals === 0 ? `已记录 ${batches} 批接收，接收只数为 0。` : ""}
        {unit === "month" ? "截至最近一次接收月份的 6 个月接收只数" : "当月每日接收只数变化"}
      </Typography.Text>
    </div>
  );
});

const StrainDistribution = memo(function StrainDistribution({
  items,
  chartTheme,
}: {
  items: Array<{ strain: string; animals: number }>;
  chartTheme: DashboardChartTheme;
}) {
  const {
    token: { blue6, cyan6, purple6, gold6, magenta6, colorTextSecondary },
  } = theme.useToken();
  const { total, data } = useMemo(() => {
    const total = items.reduce((sum, item) => sum + item.animals, 0);
    const sorted = [...items].sort((left, right) => right.animals - left.animals);
    const otherAnimals = sorted.slice(5).reduce((sum, item) => sum + item.animals, 0);
    return {
      total,
      data: [
        ...sorted.slice(0, 5).map((item) => ({
          type: item.strain,
          value: Math.log1p(item.animals),
          animals: item.animals,
          percent: total ? (item.animals / total) * 100 : 0,
        })),
        ...(otherAnimals > 0
          ? [
              {
                type: "其他",
                value: Math.log1p(otherAnimals),
                animals: otherAnimals,
                percent: total ? (otherAnimals / total) * 100 : 0,
              },
            ]
          : []),
      ],
    };
  }, [items]);
  const config = useMemo<RoseConfig>(() => {
    const single = data.length === 1;
    return {
      data,
      theme: chartTheme,
      xField: "type",
      yField: "value",
      colorField: "type",
      radius: 0.85,
      innerRadius: single ? 0.65 : 0.15,
      style: { inset: single ? 0 : 2 },
      axis: false,
      height: 280,
      scale: {
        x: { paddingInner: 0, paddingOuter: 0 },
        color: { range: [blue6, cyan6, purple6, gold6, magenta6, colorTextSecondary] },
      },
      label: {
        text: (item: { percent: number }) => `${item.percent.toFixed(0)}%`,
        position: "outside",
      },
      legend: {
        color: {
          position: "bottom",
          layout: { justifyContent: "center" },
          labelFormatter: (label: string) => (label.length > 14 ? `${label.slice(0, 11)}…` : label),
        },
      },
      tooltip: {
        title: "type",
        items: [
          (datum: { animals: number; percent: number }) => ({
            name: "接收只数",
            value: `${datum.animals}（${datum.percent.toFixed(0)}%）`,
          }),
        ],
      },
    };
  }, [data, chartTheme, blue6, cyan6, purple6, gold6, magenta6, colorTextSecondary]);
  return (
    <div className="ant-dashboard-pie">
      {total > 0 && (
        <span className="app-visually-hidden">
          {data.map((item) => `${item.type} ${item.animals} 只，占 ${item.percent.toFixed(1)}%`).join("，")}
        </span>
      )}
      <DeferredChart height={280}>
        <DashboardChartState
          height={280}
          message={!items.length ? "当前统计范围暂无品系统计" : total === 0 ? "已记录品系，接收只数均为 0" : undefined}
        >
          <RoseChart {...config} />
        </DashboardChartState>
      </DeferredChart>
      {total > 0 && (
        <Typography.Text type="secondary" className="ant-dashboard-trend-caption">
          {items.length === 10 ? "接收量前 10 个品系" : `${items.length} 个品系`} · 共 {total.toLocaleString("zh-CN")}{" "}
          只
        </Typography.Text>
      )}
    </div>
  );
});

const RoomOverviewCard = memo(function RoomOverviewCard({
  rooms,
  chartTheme,
}: {
  rooms: RoomOverview[];
  chartTheme: DashboardChartTheme;
}) {
  const mobile = useIsMobileLayout();
  const [selection, setSelection] = useState("__all__");
  const room = rooms.find((item) => item.roomName === selection);
  const selected = room ? selection : "__all__";
  const trendUnit = rooms[0]?.trendUnit ?? "day";
  const unit = trendUnit === "month" ? "笼日" : "笼数";
  const chartData = useMemo(() => {
    // Historical rows carry a year-month label. Month numbers alone collide across years.
    const toDatum = (point: RoomOverview["trend"][number]) => ({
      day: trendUnit === "month" ? point.label || `${point.day}月` : `${point.day}日`,
      cages: point.cages,
    });
    if (room) return room.trend.map(toDatum);
    const points = rooms.flatMap((item) => item.trend.map((point) => ({ ...toDatum(point), roomName: item.roomName })));
    if (trendUnit !== "month") return points;
    const months = new Intl.Collator("zh-CN", { numeric: true });
    return points.sort((a, b) => months.compare(a.day, b.day));
  }, [rooms, room, trendUnit]);
  const roomColors = useMemo(() => {
    const colors = new Map<string, string>();
    rooms.forEach((room, index) => {
      // Match the original findIndex: repeated legacy names use the first color.
      if (!colors.has(room.roomName)) colors.set(room.roomName, ROOM_PALETTE[index % ROOM_PALETTE.length]);
    });
    return colors;
  }, [rooms]);
  const totalCageDays =
    selected === "__all__" ? rooms.reduce((sum, item) => sum + item.cageDays, 0) : room?.cageDays || 0;
  // Sorting monthly points can change encounter order. Keep the legend aligned with the plotted colors.
  const palette = useMemo(() => ({ domain: [...roomColors.keys()], range: [...roomColors.values()] }), [roomColors]);
  const options = useMemo(
    () => [{ value: "__all__", label: "全部饲养间" }, ...palette.domain.map((value) => ({ value, label: value }))],
    [palette],
  );
  const selectedColor = roomColors.get(selected) ?? ROOM_PALETTE[0];
  const config = useMemo<AreaConfig>(
    () => ({
      data: chartData,
      theme: chartTheme,
      xField: "day",
      yField: "cages",
      colorField: selected === "__all__" ? "roomName" : undefined,
      stack: selected === "__all__",
      scale: selected === "__all__" ? { color: palette, y: { nice: true } } : { y: { nice: true } },
      height: 220,
      axis: {
        x: { title: false, labelAutoRotate: false, labelFormatter: (value: string) => value.replace("日", "") },
        y: { title: false },
      },
      style: {
        fill: (seriesData: RoomAreaDatum[]) => {
          const roomName = seriesData[0]?.roomName;
          const color =
            selected === "__all__"
              ? ((roomName === undefined ? undefined : roomColors.get(roomName)) ?? ROOM_PALETTE[0])
              : selectedColor;
          return `linear-gradient(90deg, ${hexToRgba(color, 0.95)} 0%, ${hexToRgba(color, 0.58)} 52%, ${hexToRgba(color, 0.16)} 100%)`;
        },
      },
      line: selected === "__all__" ? undefined : { style: { stroke: selectedColor, lineWidth: 2 } },
      tooltip: {
        title: "day",
        items:
          selected === "__all__"
            ? [(datum: RoomAreaDatum) => ({ name: datum.roomName || unit, value: datum.cages })]
            : [(datum: RoomAreaDatum) => ({ name: selected, value: datum.cages })],
      },
      legend: { color: { position: "bottom", layout: { justifyContent: "center" } } },
    }),
    [chartData, chartTheme, palette, roomColors, selected, selectedColor, unit],
  );
  const statistics = (
    <>
      <div className="ant-dashboard-room-toolbar">
        <Select
          aria-label="选择饲养间"
          options={options}
          value={selected}
          style={{ width: mobile ? "100%" : 180 }}
          onChange={setSelection}
        />
        <Typography.Text type="secondary">
          {trendUnit === "month" ? "每月笼日" : "每日笼数"} · 总笼日{" "}
          {rooms.length ? totalCageDays.toLocaleString("zh-CN") : "—"}
        </Typography.Text>
      </div>
      <div className="ant-dashboard-room-area">
        <DeferredChart height={220}>
          <DashboardChartState
            height={220}
            message={
              !rooms.length ? "当前统计范围暂无笼位统计" : !chartData.length ? "当前筛选下暂无笼位趋势记录" : undefined
            }
          >
            <AreaChart {...config} />
          </DashboardChartState>
        </DeferredChart>
      </div>
    </>
  );
  return mobile ? (
    statistics
  ) : (
    <Card
      className="ant-dashboard-section"
      size="small"
      title={
        <SectionTitle help="已保存数量统计表按自然日展开，沿用最近一次记录的笼数。各日笼数相加得到总笼日。历史合计按年月展示笼日。">
          饲养间笼位统计
        </SectionTitle>
      }
    >
      {statistics}
    </Card>
  );
});

function DashboardError({ retry }: { retry: () => void }) {
  return <PageState detail="运营数据加载失败，请检查服务连接后重新加载。" retry={retry} title="运营数据加载失败" />;
}
