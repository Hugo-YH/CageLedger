import { lazy, memo, Suspense, useMemo } from "react";
import { Skeleton, theme } from "antd";
import type { G2Chart } from "@ant-design/plots/es/core/base/chart";
import type { DualAxesConfig } from "@ant-design/plots/es/components/dual-axes";
import type { CageTotals } from "../../../../contracts/husbandry";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useResolvedTheme } from "../../../state/ui";
import { type BalanceUnit, count } from "./model";

const DualAxes = lazy(() => import("@ant-design/plots/es/components/dual-axes"));

type Point = { day: string; balance: number | null; added: number | null; removed: number | null };

function reading(value: number | null, unit: BalanceUnit) {
  return value == null ? "无记录" : count(Math.abs(value)) + " " + unit;
}

function balanceDomain(points: Point[], average: number) {
  const values = points.map((p) => p.balance).filter((v) => v != null);
  const min = Math.min(average, ...values);
  const max = Math.max(average, ...values);
  const offset = Math.max(1, (max - min) * 0.12);
  return [Math.max(0, Math.floor(min - offset)), Math.ceil(max + offset)];
}

function integerTick(value: string) {
  return Number.isInteger(+value) ? count(+value) : "";
}

export type TrendChart = Pick<G2Chart, "on" | "off" | "emit">;

// Giving the daily table a chart handle must not redraw the same plot and clear its tooltip.
export const TrendPlot = memo(function TrendPlot({
  data,
  unit,
  month,
  onChart,
}: {
  data: CageTotals;
  unit: BalanceUnit;
  month: number;
  onChart?: (instance: TrendChart) => void;
}) {
  const { token } = theme.useToken();
  const mode = useResolvedTheme();
  const mobile = useIsMobileLayout();
  const { days, average } = unit === "笼" ? data : data.animals;
  const points = useMemo(
    () =>
      days.map((balance, index) => ({
        day: String(index + 1),
        balance,
        added: data.added[index],
        // Negative coordinates place removals below zero. The actual count stays positive in the report.
        removed: data.removed[index] == null ? null : -data.removed[index],
      })),
    [days, data.added, data.removed],
  );
  const config = useMemo<DualAxesConfig>(() => {
    const children: Extract<DualAxesConfig["children"], unknown[]>[number][] = [];
    const title = (d: Point) => month + "月" + d.day + "日";
    const incoming = Math.max(0, ...points.map((p) => p.added ?? 0));
    const outgoing = Math.max(0, ...points.map((p) => -(p.removed ?? 0)));
    const movements = points.some((p) => p.added != null || p.removed != null);
    const axis = { title: false, tick: false, labelFormatter: integerTick };
    if (movements) {
      // Both directions share a linear scale, independent of the balance axis.
      const scale = {
        y: {
          key: "movement",
          independent: false,
          domain: [-Math.max(1, outgoing), Math.max(1, incoming)],
          tickCount: 6,
          nice: true,
        },
      };
      const movementAxis = { y: { ...axis, position: "right" as const, grid: average == null } };
      for (const field of ["added", "removed"] as const) {
        const name = field === "added" ? "新增动物" : "减少动物";
        const color = field === "added" ? token.colorSuccess : token.colorError;
        children.push({
          type: "interval",
          yField: field,
          scale,
          axis: movementAxis,
          style: { fill: color, fillOpacity: mode === "dark" ? 0.38 : 0.23 },
          tooltip: { title, items: [(d: Point) => ({ name, color, value: reading(d[field], "只") })] },
        });
      }
      children.push({
        type: "lineY",
        data: [0],
        scale,
        style: { stroke: token.colorTextTertiary, lineWidth: 1 },
        tooltip: false,
      });
    }
    if (average != null) {
      const scale = {
        y: {
          key: "balance",
          independent: false,
          zero: false,
          domain: balanceDomain(points, average),
          nice: true,
          tickCount: 5,
        },
      };
      children.push({
        type: "line",
        yField: "balance",
        scale,
        axis: { y: { ...axis, position: "left", grid: true, gridLineDash: [3, 3] } },
        tooltip: {
          title,
          items: [
            (d: Point) => ({ name: "在养" + unit + "数", color: token.colorPrimary, value: reading(d.balance, unit) }),
          ],
        },
        style: { stroke: token.colorPrimary, lineWidth: 2.2, connect: false },
        point: {
          scale,
          shapeField: "point",
          size: mobile ? 2 : 3,
          style: { stroke: token.colorPrimary, lineWidth: 1.5, fill: token.colorBgContainer },
        },
        annotations: [
          {
            type: "lineY",
            data: [average],
            scale,
            style: { stroke: token.colorTextSecondary, lineDash: [5, 5], lineWidth: 1 },
            tooltip: false,
          },
        ],
      });
    }
    return {
      data: points,
      height: mobile ? 208 : 242,
      autoFit: true,
      animate: false,
      legend: false,
      theme: {
        type: mode,
        view: { viewFill: "transparent", plotFill: "transparent" },
        axis: {
          labelFill: token.colorTextSecondary,
          labelOpacity: 1,
          labelFontSize: token.fontSizeSM,
          gridStroke: token.colorBorder,
          gridStrokeOpacity: 0.65,
        },
      },
      paddingLeft: mobile ? 40 : 54,
      paddingRight: movements ? (mobile ? 36 : 54) : 20,
      paddingTop: 10,
      paddingBottom: 28,
      xField: "day",
      scale: { x: { type: "band", domain: points.map((p) => p.day), paddingInner: 0.38 } },
      axis: {
        x: {
          title: false,
          tick: false,
          labelAutoRotate: false,
          labelAutoHide: false,
          labelFormatter: (day: string) => {
            const n = Number(day);
            const step = mobile ? 10 : 5;
            return n === 1 || n === points.length || (n % step === 0 && points.length - n > step / 2) ? day + "日" : "";
          },
        },
      },
      interaction: { tooltip: { shared: true, crosshairsY: true } },
      children,
    };
  }, [mode, token, average, points, mobile, unit, month]);

  return (
    <>
      <div className="app-visually-hidden">
        {points.map((p) => p.day + "日 " + reading(p.balance, unit)).join("，")}。
        {points
          .map((p) => p.day + "日新增 " + reading(p.added, "只") + "，减少 " + reading(p.removed, "只"))
          .join("；")}
      </div>
      <Suspense fallback={<Skeleton title={false} paragraph={{ rows: 5 }} />}>
        <div aria-hidden="true" style={{ height: config.height }}>
          <DualAxes
            key={mode + unit}
            {...config}
            onReady={(plot) => {
              if (!onChart) return;
              const chart = plot.chart as G2Chart;
              chart.once("afterrender", () => onChart(chart));
            }}
          />
        </div>
      </Suspense>
    </>
  );
});
