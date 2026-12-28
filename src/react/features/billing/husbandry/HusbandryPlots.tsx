import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { Card, Empty, Flex, Skeleton, Tag, Typography, theme } from "antd";
import type { LineConfig } from "@ant-design/plots/es/components/line";
import type { MonthlyCages, PrincipalCages, ProtocolCages } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useResolvedTheme } from "../../../state/ui";
import { count, principalName, protocolName } from "./model";

const Line = lazy(() => import("@ant-design/plots/es/components/line"));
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

type Point = { day: string; value: number | null };

function TrendLine({ days, average }: Pick<MonthlyCages, "days" | "average">) {
  const { token, palette } = usePlotTheme();
  const mobile = useIsMobileLayout();
  const config = useMemo<LineConfig>(() => {
    const points = days.map((value, index) => ({ day: String(index + 1), value }));
    const values = days.filter((value) => value != null);
    if (average != null) values.push(average);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const offset = Math.max(1, (max - min) * 0.12);
    return {
      height,
      autoFit: true,
      animate: false,
      legend: false,
      theme: palette,
      xField: "day",
      yField: "value",
      data: points,
      paddingLeft: 48,
      paddingRight: 18,
      paddingTop: 10,
      paddingBottom: 28,
      scale: {
        x: { type: "point", domain: points.map((p) => p.day) },
        y: {
          zero: false,
          domain: [Math.max(0, Math.floor(min - offset)), Math.ceil(max + offset)],
          nice: true,
          tickCount: 5,
        },
      },
      axis: {
        x: {
          title: false,
          tick: false,
          labelAutoRotate: false,
          labelAutoHide: false,
          labelFormatter: (day: string) => {
            const n = Number(day);
            return n === 1 || n === days.length || (n % (mobile ? 10 : 5) === 0 && days.length - n > 2)
              ? day + "日"
              : "";
          },
        },
        y: {
          title: false,
          tick: false,
          grid: true,
          gridLineDash: [3, 3],
          labelFormatter: (v: string) => (Number.isInteger(+v) ? count(+v) : ""),
        },
      },
      tooltip: {
        title: (d: Point) => d.day + "日",
        items: [(d: Point) => ({ name: "在养", value: d.value == null ? "无记录" : count(d.value) + " 笼" })],
      },
      annotations:
        average == null
          ? []
          : [
              {
                type: "lineY",
                data: [average],
                style: { stroke: token.colorTextSecondary, lineDash: [5, 5], lineWidth: 1 },
                tooltip: false,
              },
            ],
      style: { stroke: token.colorPrimary, lineWidth: 2.4, connect: false },
      point: {
        shapeField: "point",
        size: mobile ? 2 : 3,
        style: { stroke: token.colorPrimary, lineWidth: 1.6, fill: token.colorBgContainer },
      },
    };
  }, [days, average, palette, token, mobile]);

  return (
    <>
      <div className="app-visually-hidden">
        {days.map((v, i) => `${i + 1}日 ${v == null ? "无记录" : count(v) + " 笼"}`).join("，")}
      </div>
      <Suspense fallback={<Skeleton title={false} paragraph={{ rows: 5 }} />}>
        <div aria-hidden="true" style={{ height }}>
          <Line key={palette.type} {...config} />
        </div>
      </Suspense>
    </>
  );
}

export function TrendCard({
  report,
  selected,
  protocol,
  onSelect,
}: {
  report: MonthlyCages;
  selected?: PrincipalCages;
  protocol?: ProtocolCages;
  onSelect: (pi?: string) => void;
}) {
  const { days, average, closing } = protocol ?? selected ?? report;
  const chart = useRef<HTMLElement>(null);
  const name = selected ? principalName(selected.pi) : "全部项目负责人";
  const scope = protocol ? name + " · " + protocolName(protocol.iacuc) : name;
  useEffect(() => {
    if (selected) {
      chart.current?.focus({ preventScroll: true });
      chart.current?.scrollIntoView({ block: "nearest" });
    }
  }, [selected, protocol]);

  return (
    <section ref={chart} tabIndex={-1} aria-label={scope + "的每日在养趋势"}>
      <Card size="small">
        <Flex justify="space-between" align="center" gap="small" wrap className="husbandry-heading">
          <Flex gap="small" align="center" wrap>
            <Typography.Text strong className="husbandry-title">
              每日在养趋势
            </Typography.Text>
            {selected ? (
              <>
                <Tag color="blue" className="husbandry-scope">
                  项目负责人 <strong>{name}</strong>
                </Tag>
                {protocol && (
                  <Tag color="blue" className="husbandry-scope">
                    伦理编号 <strong>{protocolName(protocol.iacuc)}</strong>
                  </Tag>
                )}
                <Flex gap="small" wrap>
                  {protocol && <Button onClick={() => onSelect(selected.pi)}>返回项目负责人趋势</Button>}
                  <Button onClick={() => onSelect()}>返回总趋势</Button>
                </Flex>
              </>
            ) : (
              <Typography.Text type="secondary">{name}</Typography.Text>
            )}
          </Flex>
          {average != null && <span className="husbandry-guide">日均线</span>}
        </Flex>
        <div className="husbandry-trend">
          <dl className="husbandry-metrics">
            <div>
              <dt>日均在养</dt>
              <dd>
                <strong>{count(average)}</strong> 笼
              </dd>
            </div>
            <div>
              <dt>月末在养</dt>
              <dd>
                <strong>{count(closing)}</strong> 笼
              </dd>
            </div>
          </dl>
          {average == null ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={protocol ? "该伦理没有笼数记录" : "该项目负责人没有笼数记录"}
            />
          ) : (
            <TrendLine key={scope} days={days} average={average} />
          )}
        </div>
      </Card>
    </section>
  );
}
