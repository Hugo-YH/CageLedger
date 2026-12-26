import { useState } from "react";
import { Card, Empty, Flex, Progress, Segmented, Typography } from "antd";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { rankedLoad, scopes, sections, share, type Drill, type Scope } from "./load";
import { count, numberOf } from "./model";

export function HusbandryService({
  report,
  total,
  open,
  drill,
}: {
  report: HusbandryReport;
  total: ReportRow;
  open: (name: string) => void;
  drill: Drill;
}) {
  const [scope, setScope] = useState<Scope>("roomId");
  const [measure, setMeasure] = useState("笼日");
  const animals = measure === "只日";
  const rows = rankedLoad(report.charts, scope, animals);
  const denominator = numberOf(total, animals ? "animalDays" : "cageDays");
  return (
    <Card
      className="husbandry-chart"
      size="small"
      title="期间服务量"
      extra={
        <Button type="link" size="small" onClick={() => open(sections[scope])}>
          全部{scopes[scope]}
        </Button>
      }
    >
      <Flex vertical gap="middle">
        <div className="husbandry-service-totals">
          {Object.entries({
            roomCount: "在养房间",
            speciesCount: "动物种类",
            piCount: "负责人组",
            iacucCount: "伦理项目",
          }).map(([key, label]) => (
            <div key={key}>
              <span className="husbandry-caption">{label}</span>
              <strong>{count(numberOf(total, key))}</strong>
            </div>
          ))}
        </div>
        <Flex align="center" gap="small" wrap justify="space-between">
          <Segmented<Scope>
            aria-label="服务量分组"
            options={Object.entries(scopes).map(([value, label]) => ({ value: value as Scope, label }))}
            value={scope}
            onChange={setScope}
          />
          <Segmented aria-label="服务量单位" options={["笼日", "只日"]} value={measure} onChange={setMeasure} />
        </Flex>
        {rows.length ? (
          <div>
            <Flex justify="space-between" className="husbandry-caption" gap={8} wrap>
              <span>
                {scopes[scope]} · 按{measure}列前五
              </span>
              <span>已知{measure} / 占比</span>
            </Flex>
            {rows.map((row, i) => {
              const part = share(row.value, denominator);
              return (
                <div className="husbandry-ranked" key={i}>
                  <div className="husbandry-group">
                    {row.context && <span className="husbandry-caption">{row.context} · </span>}
                    <Typography.Text strong>{row.name}</Typography.Text>
                  </div>
                  <strong>{count(row.value)}</strong>
                  <span className="husbandry-share">
                    {part == null ? "—" : part > 0 && part < 0.1 ? "<0.1%" : part.toFixed(1) + "%"}
                  </span>
                  {row.filter ? (
                    <Button
                      type="link"
                      size="small"
                      aria-label={"查看" + row.name + "的伦理项目"}
                      onClick={() => drill(scope, row.filter)}
                    >
                      明细
                    </Button>
                  ) : (
                    <span />
                  )}
                  {part != null && <Progress percent={part} size="small" showInfo={false} className="husbandry-bar" />}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={"本期没有可汇总的" + measure} />
        )}
        <div className="husbandry-caption">
          范围内曾有正结余的项目计入在养数。占比以全部已知{measure}为分母，包含期末已清空的房间。
          {scope === "pi" && "联合负责人按整组计一次，不拆分到个人。"}
        </div>
      </Flex>
    </Card>
  );
}
