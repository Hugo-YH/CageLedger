import { lazy, Suspense, useMemo, type ReactNode } from "react";
import { Card, Empty, Flex, Segmented, Skeleton, Typography, theme } from "antd";
import type { BarConfig } from "@ant-design/plots/es/components/bar";
import type { LineConfig } from "@ant-design/plots/es/components/line";
import type { ColumnConfig } from "@ant-design/plots/es/components/column";
import type { ClosingGroup } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useResolvedTheme } from "../../../state/ui";
import { count, type TrendPoint } from "./model";

const Line = lazy(() => import("@ant-design/plots/es/components/line"));
const Bar = lazy(() => import("@ant-design/plots/es/components/bar"));
const Column = lazy(() => import("@ant-design/plots/es/components/column"));
const height = 228;

function usePlotTheme() {
  const { token } = theme.useToken();
  const mode = useResolvedTheme();
  const palette = useMemo(
    () => ({
      // G2's light/dark themes retain the axis defaults when merging Ant Design tokens.
      type: mode,
      view: { viewFill: "transparent", plotFill: "transparent" },
      axis: {
        labelFill: token.colorTextSecondary,
        labelOpacity: 1,
        labelFontSize: token.fontSizeSM,
        tickStroke: token.colorBorder,
        gridStroke: token.colorBorder,
        gridStrokeOpacity: 0.7,
      },
      label: { fill: token.colorText, fontSize: token.fontSizeSM },
      defaultColor: token.colorPrimary,
    }),
    [mode, token],
  );
  return { token, palette };
}

function ChartFrame({ present, children, animals }: { present: boolean; children: ReactNode; animals?: boolean }) {
  if (!present)
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={animals ? "所选范围没有可展示的只数" : "所选范围没有可展示的笼数"}
      />
    );
  return (
    <Suspense
      fallback={
        <div role="status" aria-label="正在加载图表">
          <Skeleton title={false} paragraph={{ rows: 4 }} />
        </div>
      }
    >
      <div aria-hidden="true" style={{ height }}>
        {children}
      </div>
    </Suspense>
  );
}

type SwitchProps = { selected: boolean; onSwitch: (value: boolean) => void; onDetails: () => void };
export function TrendCard({
  points,
  animals,
  onAnimals,
  annual,
  average,
  selected,
  onSwitch,
  onDetails,
}: SwitchProps & {
  points: TrendPoint[];
  animals: boolean;
  onAnimals: (value: boolean) => void;
  annual: boolean;
  average: number | null;
}) {
  const { token, palette } = usePlotTheme();
  const mobile = useIsMobileLayout();
  const unit = animals ? "只" : "笼";
  const name =
    (annual ? (selected ? (animals ? "月末登记" : "月末") : "逐月日均") : animals ? "登记" : "已知") + unit + "数";
  const hasAverage = average != null && !(annual && selected) && points.some((p) => p.value != null);
  const config = useMemo<LineConfig | ColumnConfig>(() => {
    const values = points.flatMap((p) => (p.value == null ? [] : [p.value]));
    if (hasAverage) values.push(average);
    const min = Math.min(...values),
      max = Math.max(...values);
    const offset = Math.max(1, (max - min) * 0.12);
    const common = {
      height,
      autoFit: true,
      animate: false,
      legend: false as const,
      xField: "slot",
      yField: "value",
      theme: palette,
      paddingLeft: 48,
      paddingRight: 12,
      paddingTop: annual ? 20 : 8,
      paddingBottom: 28,
      axis: {
        x: {
          title: false,
          tick: false,
          line: false,
          labelAutoRotate: false,
          labelAutoHide: false,
          labelFormatter: (slot: string) => {
            const n = Number(slot);
            if (annual) return mobile && n % 2 === 0 ? "" : n + "月";
            const step = mobile ? 10 : 5;
            return selected || n === 1 || n === points.length || (n % step === 0 && points.length - n > 2)
              ? n + "日"
              : "";
          },
        },
        y: {
          title: false,
          tick: false,
          labelAutoRotate: false,
          grid: true,
          gridLineDash: [3, 3],
          labelFormatter: (v: string) => (Number.isInteger(+v) ? count(+v) : ""),
        },
      },
      tooltip: {
        title: (d: TrendPoint) => d.label + " · " + d.status,
        items: [(d: TrendPoint) => ({ name, value: d.value == null ? "—" : count(d.value) + " " + unit })],
      },
      annotations: hasAverage
        ? [
            {
              type: "lineY",
              data: [average],
              style: { stroke: token.colorTextSecondary, lineDash: [5, 5], lineWidth: 1 },
              tooltip: false,
            },
          ]
        : [],
    };
    const domain = points.map((p) => p.slot);
    if (annual)
      return {
        ...common,
        data: points.filter((p) => p.value != null),
        scale: { x: { type: "band", domain, paddingInner: 0.46 }, y: { zero: true, nice: true, tickCount: 5 } },
        label: mobile
          ? false
          : {
              text: (d: TrendPoint) => count(d.value),
              position: "top",
              style: { fill: token.colorText, fontSize: token.fontSizeSM, textBaseline: "bottom", dy: -4 },
            },
        style: { fill: token.colorPrimary, fillOpacity: 0.9, radiusTopLeft: 4, radiusTopRight: 4, maxWidth: 36 },
      };
    return {
      ...common,
      data: points,
      scale: {
        x: { type: "point", domain },
        y: {
          zero: false,
          domain: values.length ? [Math.max(0, Math.floor(min - offset)), Math.ceil(max + offset)] : [0, 1],
          nice: true,
          tickCount: 5,
        },
      },
      connectNulls: false,
      style: { stroke: token.colorPrimary, lineWidth: 2.4, connect: false },
      point: {
        shapeField: "point",
        size: mobile && !selected ? 2 : 3,
        style: { stroke: token.colorPrimary, lineWidth: 1.6, fill: token.colorBgContainer },
      },
    };
  }, [points, annual, hasAverage, average, palette, token, name, selected, mobile, unit]);
  const present = points.some((p) => p.value != null);
  return (
    <Card size="small" className="husbandry-chart">
      <Flex wrap align="center" justify="space-between" gap={8}>
        <Typography.Text strong className="husbandry-title">
          {annual ? "逐月在养趋势" : "在养趋势"}
        </Typography.Text>
        <Flex gap="small" wrap>
          <Segmented
            aria-label="趋势指标"
            options={["笼数", "只数"]}
            value={animals ? "只数" : "笼数"}
            onChange={(v) => onAnimals(v === "只数")}
          />
          <Segmented
            aria-label="趋势范围"
            options={
              annual
                ? [
                    { value: 0, label: "月日均" },
                    { value: 1, label: "月末" },
                  ]
                : [
                    { value: 0, label: "每日" },
                    { value: 1, label: "周五与月末" },
                  ]
            }
            value={Number(selected)}
            onChange={(value) => onSwitch(Boolean(value))}
          />
        </Flex>
      </Flex>
      <Flex className="husbandry-caption" wrap gap={12}>
        <span>
          {name}（{unit}）
        </span>
        {hasAverage && (
          <span className="husbandry-guide">
            {annual ? "年内" : "本月"}登记日均 {count(average)}
          </span>
        )}
      </Flex>
      <ChartFrame present={present} animals={animals}>
        {annual ? <Column key={palette.type} {...config} /> : <Line key={palette.type} {...config} />}
      </ChartFrame>
      <Flex align="center" justify="space-between" gap={4}>
        <span className="husbandry-caption">
          {annual ? "无登记月份留空，月末取当月截止日" : selected ? "周五与月末重合只计一次" : "缺报日仅计已知小计"}
        </span>
        <Button type="link" size="small" onClick={onDetails}>
          {annual ? "逐月明细" : selected ? "取数日明细" : "每日明细"}
        </Button>
      </Flex>
    </Card>
  );
}

export function DistributionCard({ groups, selected, onSwitch, onDetails }: SwitchProps & { groups: ClosingGroup[] }) {
  const { token, palette } = usePlotTheme();
  const ranked = useMemo(() => groups.filter((r) => r.cages != null), [groups]);
  const data = useMemo(() => ranked.slice(0, 6).map((r, i) => ({ ...r, id: String(i) })), [ranked]);
  const config = useMemo<BarConfig>(
    () => ({
      data,
      height,
      autoFit: true,
      animate: false,
      legend: false,
      theme: palette,
      xField: "id",
      yField: "cages",
      paddingLeft: selected ? 64 : 88,
      paddingRight: 54,
      paddingTop: 4,
      paddingBottom: 6,
      scale: { y: { zero: true, nice: false }, x: { paddingInner: 0.5, paddingOuter: 0.4 } },
      axis: {
        x: {
          title: false,
          tick: false,
          line: false,
          labelAutoHide: false,
          labelAutoRotate: false,
          labelFill: token.colorText,
          labelFormatter: (id: string) => {
            const label = data[Number(id)].name;
            return label.length > 6 ? label.slice(0, 5) + "…" : label;
          },
        },
        y: false,
      },
      style: { fill: token.colorPrimary, fillOpacity: 0.9, radiusTopLeft: 3, radiusTopRight: 3, maxWidth: 22 },
      label: {
        text: (d: ClosingGroup) => count(d.cages),
        position: "right",
        style: { fill: token.colorText, textAlign: "start", dx: 8, fontSize: token.fontSizeSM },
      },
      tooltip: {
        title: "name",
        items: [(d: ClosingGroup) => ({ name: "期末已知笼数", value: count(d.cages) + " 笼" })],
      },
    }),
    [data, selected, token, palette],
  );
  const missing = groups.length - ranked.length;
  return (
    <Card size="small" className="husbandry-chart">
      <Flex wrap align="center" justify="space-between" gap={8}>
        <Typography.Text strong className="husbandry-title">
          期末笼数分布
        </Typography.Text>
        <Segmented
          aria-label="分布维度"
          options={[
            { value: 0, label: "饲养间" },
            { value: 1, label: "动物种类" },
          ]}
          value={Number(selected)}
          onChange={(value) => onSwitch(Boolean(value))}
        />
      </Flex>
      <div className="husbandry-caption">按已知笼数排序{ranked.length > 6 ? "，显示前 6 项" : ""}（笼）</div>
      <ChartFrame present={data.length > 0}>
        <Bar key={palette.type} {...config} />
      </ChartFrame>
      <Flex align="center" justify="space-between" gap={4}>
        <span className="husbandry-caption">
          {missing ? missing + " 项缺笼数，未绘制" : "共 " + groups.length + " 项"}
        </span>
        <Button type="link" size="small" onClick={onDetails}>
          {selected ? "全部种类" : "全部房间"}
        </Button>
      </Flex>
    </Card>
  );
}
