import { useEffect, useRef } from "react";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Alert, Card, Empty, Flex, Tag, Typography } from "antd";
import type { CageTotals, MonthlyCages, PrincipalCages, ProtocolCages } from "../../../../contracts/husbandry";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { type BalanceUnit, count, movementTotal, principalName, protocolName } from "./model";
import { TrendPlot, type TrendChart } from "./TrendPlot";

function coverageNote(data: CageTotals, report: MonthlyCages, unit: BalanceUnit) {
  const balance = unit === "笼" ? data : data.animals;
  const denominator = (unit === "笼" ? report : report.animals).recordedDays;
  const missing = balance.days.length - balance.recordedDays;
  const notes = [];
  if (!balance.recordedDays) {
    notes.push("当前范围没有" + unit + "数记录。");
  } else if (missing || balance.partialDays) {
    const gaps = [missing && missing + " 天无记录", balance.partialDays && balance.partialDays + " 天仅部分表有记录"];
    notes.push(
      unit + "数有 " + gaps.filter(Boolean).join("，") + "。日均按筛选范围内有记录的 " + denominator + " 天计算。",
    );
  }
  if (data.movementMissingSheets) {
    notes.push(data.movementMissingSheets + " 张表缺少完整的动物增减数据，仅汇总已知只数。");
  }
  return notes.join("");
}

function Metric({
  label,
  value,
  unit,
  tone,
  arrow,
}: {
  label: string;
  value: number | null;
  unit: BalanceUnit;
  tone?: string;
  arrow?: string;
}) {
  return (
    <div className={tone}>
      <dt>{label}</dt>
      <dd>
        <strong>
          {value != null && arrow && <span aria-hidden>{arrow}</span>}
          {count(value)}
        </strong>
        {value != null && " " + unit}
      </dd>
    </div>
  );
}

export function TrendCard({
  report,
  selected,
  protocol,
  unit,
  onSelect,
  onChart,
}: {
  report: MonthlyCages;
  selected?: PrincipalCages;
  protocol?: ProtocolCages;
  unit: BalanceUnit;
  onSelect: (pi?: string, iacuc?: string) => void;
  onChart?: (instance: TrendChart) => void;
}) {
  const data = protocol ?? selected ?? report;
  const { opening, average, closing } = unit === "笼" ? data : data.animals;
  const added = movementTotal(data.added);
  const removed = movementTotal(data.removed);
  const movements = added != null || removed != null;
  const chart = useRef<HTMLElement>(null);
  const name = selected ? principalName(selected.pi) : "全部项目负责人";
  const scope = protocol ? name + " · " + protocolName(protocol.iacuc) : name;
  const note = coverageNote(data, report, unit);
  useEffect(() => {
    if (selected) {
      chart.current?.focus({ preventScroll: true });
      chart.current?.scrollIntoView({ block: "nearest" });
    }
  }, [selected, protocol]);

  return (
    <section ref={chart} className="husbandry-overview" tabIndex={-1} aria-label={scope + "的每日在养趋势"}>
      {selected && (
        <Flex wrap gap="small" align="center">
          <Button icon={<ArrowLeftOutlined />} onClick={() => onSelect()}>
            返回总趋势
          </Button>
          {protocol && (
            <Button icon={<ArrowLeftOutlined />} onClick={() => onSelect(selected.pi)}>
              返回项目负责人趋势
            </Button>
          )}
          <Tag color="blue" className="husbandry-scope">
            项目负责人 <strong>{name}</strong>
          </Tag>
          {protocol && (
            <>
              <Flex align="center" gap="small" className="husbandry-switch">
                <Typography.Text type="secondary">伦理编号</Typography.Text>
                <Select<string>
                  aria-label="切换伦理编号"
                  className="husbandry-switch-input"
                  value={protocol.iacuc}
                  options={selected.protocols.map((item) => ({ value: item.iacuc, label: protocolName(item.iacuc) }))}
                  showSearch={{ optionFilterProp: "label" }}
                  disabled={selected.protocols.length < 2}
                  onChange={(iacuc) => onSelect(selected.pi, iacuc)}
                />
              </Flex>
              <Typography.Text className="husbandry-owner">
                <Typography.Text type="secondary">实验负责人 </Typography.Text>
                {protocol.owner || "—"}
              </Typography.Text>
            </>
          )}
        </Flex>
      )}
      {note && <Alert type="warning" showIcon title={note} />}
      <Card size="small">
        <dl className="husbandry-metrics">
          <Metric label="月初在养" value={opening} unit={unit} />
          <Metric label="日均在养" value={average} unit={unit} />
          <Metric label="月末在养" value={closing} unit={unit} tone="husbandry-closing" />
          <Metric label="本月新增" value={added} unit="只" tone="husbandry-added" arrow="↑" />
          <Metric label="本月减少" value={removed} unit="只" tone="husbandry-removed" arrow="↓" />
        </dl>
      </Card>
      <Card size="small">
        <Flex justify="space-between" align="center" gap="small" wrap className="husbandry-heading">
          <Typography.Text strong className="husbandry-title">
            {selected && scope + " · "}每日在养与动物增减
          </Typography.Text>
          <Flex wrap align="center" className="husbandry-legend" gap="middle">
            {average != null && <span className="husbandry-balance">在养{unit}数</span>}
            {added != null && <span className="husbandry-added">新增动物</span>}
            {removed != null && <span className="husbandry-removed">减少动物</span>}
            {average != null && (
              <span className="husbandry-guide">
                日均 {count(average)} {unit}
              </span>
            )}
          </Flex>
        </Flex>
        <div className="husbandry-trend">
          {average == null && !movements ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无在养和动物增减记录" />
          ) : (
            <>
              <div className="husbandry-axes" aria-hidden="true">
                <span>{average != null && "在养（" + unit + "）"}</span>
                {movements && <span>动物增减（只）</span>}
              </div>
              <TrendPlot
                key={scope}
                onChart={onChart}
                data={data}
                unit={unit}
                month={Number(report.period.slice(-2))}
              />
            </>
          )}
        </div>
      </Card>
    </section>
  );
}
