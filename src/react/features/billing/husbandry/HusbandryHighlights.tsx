import { Card, Flex, Statistic, Tag, Typography, theme } from "antd";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { count, numberOf } from "./model";

export function HusbandryHighlights({
  report,
  total,
  visible,
  showPeak,
  showRules,
  showIssues,
}: {
  report: HusbandryReport;
  total: ReportRow;
  visible: boolean;
  showPeak: () => void;
  showRules: () => void;
  showIssues: () => void;
}) {
  const { token } = theme.useToken();
  const { derivedCages } = report.charts;
  const value = (key: string) => count(numberOf(total, key));
  const peak = String(total.recordedMaxDate ?? "").slice(5);
  const issues = report.sections.find((s) => s.key === "issues")?.total ?? 0;
  const metrics = [
    ["recordedAvgCages", "登记日均笼数", "笼", value("cageDays") + " 笼日 · " + value("recordedDays") + " 天有记录"],
    [
      "recordedAvgAnimals",
      "登记日均只数",
      "只",
      value("animalDays") + " 只日 · " + value("animalRecordedDays") + " 天有记录",
    ],
    [
      "cages",
      "期末已知笼数",
      "笼",
      derivedCages == null ? "取截止日的已知结余" : "其中按只折算 " + count(derivedCages) + " 笼",
    ],
    [
      "animals",
      "期末已确认只数",
      "只",
      "登记 " +
        value("registered") +
        " 只 · 已确认 " +
        value("confirmedSheets") +
        " / " +
        value("closingSheets") +
        " 张",
    ],
  ] as const;
  const partial = total.completeDays !== total.calendarDays || total.animalCompleteDays !== total.calendarDays;
  return (
    <Card size="small" className="husbandry-summary">
      <Flex align="center" wrap justify="space-between" gap="small">
        <Flex align="center" wrap gap="small">
          <Typography.Text strong>
            {total.facility === "all" ? "全部设施" : total.facilityName} · {report.period}
            {report.period.length === 4 ? " 年报" : " 月报"}
          </Typography.Text>
          <span className="husbandry-caption">
            截至 {report.asOf} · 共 {total.calendarDays} 天
          </span>
          {partial && <Tag color="warning">{total.sheetCount ? "有缺报，仅计已知值" : "本期无数量表"}</Tag>}
        </Flex>
        <Flex align="center" gap="small" wrap>
          <Button size="small" type="link" onClick={showRules}>
            折算前后对照
          </Button>
          {!!issues && (
            <Button size="small" onClick={showIssues}>
              核对清单（{issues}）
            </Button>
          )}
        </Flex>
      </Flex>
      {visible && (
        <div className="husbandry-metrics">
          {metrics.map(([key, title, unit, subtitle]) => (
            <div key={key}>
              <Statistic
                title={title}
                value={value(key)}
                formatter={() => value(key)}
                suffix={<span className="husbandry-caption">{unit}</span>}
                styles={{
                  content: {
                    fontWeight: token.fontWeightStrong,
                    color: key === "recordedAvgCages" ? token.colorPrimaryText : token.colorText,
                  },
                }}
              />
              <div className="husbandry-caption">{subtitle}</div>
            </div>
          ))}
        </div>
      )}
      <Flex className="husbandry-peaks" wrap align="center" gap="middle">
        <span>
          <span>单日最高笼数</span> <strong>{value("recordedMaxCages")}</strong> 笼{peak && "（" + peak + "）"}
        </span>
        <span>
          高负荷水平（完整日 P95） <strong>{value("p95Cages")}</strong> 笼 · 样本 {total.completeDays} 天
        </span>
        <span>
          单日最高只数 <strong>{value("recordedMaxAnimals")}</strong> 只
          {total.recordedMaxAnimalDate ? "（" + String(total.recordedMaxAnimalDate).slice(5) + "）" : ""}
        </span>
        {visible && peak && (
          <Button type="link" size="small" onClick={showPeak}>
            高峰日房间构成
          </Button>
        )}
      </Flex>
      {visible && !!total.sheetCount && (
        <div className="husbandry-interpretation">
          <Typography.Text strong>运行解读</Typography.Text>
          <div>
            {report.insights.comparison} {report.insights.peak}
          </div>
        </div>
      )}
    </Card>
  );
}
