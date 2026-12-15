import { Alert, Card, Flex, Statistic, Typography, theme } from "antd";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { count, coverage, numberOf } from "./model";

export function HusbandryHighlights({
  report,
  total,
  showRules,
  showIssues,
}: {
  report: HusbandryReport;
  total: ReportRow;
  showRules: () => void;
  showIssues: () => void;
}) {
  const { token } = theme.useToken();
  const { complete, partial, empty } = coverage(total);
  const { derivedCages, conflicts, islandSpecies } = report.charts;
  const pig = islandSpecies.find((row) => row.name === "豚鼠" && row.missingCages);
  const registered = numberOf(total, "registered");
  const pending = numberOf(total, "missingAnimals");
  const missing = numberOf(total, "missingCages");
  const peakDate = String(total.recordedMaxDate ?? "").slice(5);
  const issues = report.sections.find((s) => s.key === "issues")?.total ?? 0;
  const warnings = [];
  if (pig) {
    const animals = pig.registered == null ? "" : "已登记 " + count(pig.registered) + " 只，";
    warnings.push("生物岛豚鼠" + animals + pig.missingCages + " 张表待补笼数。");
  }
  if (missing && missing > (pig?.missingCages ?? 0)) warnings.push("共 " + missing + " 张表缺期末笼数。");
  if (conflicts) warnings.push(conflicts + " 条笼数与只数不一致，已按只数折算，待核。");
  if (!total.recordedDays) warnings.push("本期没有笼数登记。");
  else if (partial || empty) warnings.push("缺报按已知小计。");
  const metrics = [
    [
      "cages",
      "期末已知笼数",
      derivedCages == null ? "截至 " + report.asOf : "含按只折算 " + count(derivedCages) + " 笼",
    ],
    ["recordedAvgCages", "登记日均笼数", "有登记 " + total.recordedDays + " 天"],
    ["recordedMaxCages", "单日最高笼数", peakDate ? "峰值日期 " + peakDate : "暂无峰值"],
    ["cageDays", "已知笼日", "按日累加已知笼数"],
    [
      "animals",
      "期末已确认只数",
      registered == null
        ? "仅计已确认只数"
        : "登记 " + count(registered) + " 只" + (pending ? "，" + pending + " 张表待核" : ""),
    ],
    ["iacucCount", "期内在养伦理数", "按 IACUC 去重"],
  ] as const;
  return (
    <>
      <Card size="small">
        <div className="husbandry-metrics">
          {metrics.map(([key, title, subtitle]) => (
            <div key={key}>
              <Statistic
                title={title}
                value={count(numberOf(total, key))}
                formatter={() => count(numberOf(total, key))}
                styles={{
                  content: {
                    fontWeight: token.fontWeightStrong,
                    color: key === "cages" ? token.colorLink : token.colorText,
                  },
                }}
              />
              <Typography.Text className="husbandry-caption" type="secondary">
                {subtitle}
              </Typography.Text>
            </div>
          ))}
        </div>
      </Card>
      <Alert
        showIcon
        type={warnings.length ? "warning" : "info"}
        title={
          <Flex gap={8} wrap align="center" justify="space-between">
            <Flex gap={4} wrap align="center">
              {warnings.length > 0 && <span>{warnings.join("")}</span>}
              <Typography.Text type="secondary">
                截至 {report.asOf} · 完整 {complete} 天，部分 {partial} 天，无登记 {empty} 天
              </Typography.Text>
            </Flex>
            <Flex wrap gap={4}>
              <Button type="link" size="small" onClick={showRules}>
                折算前后对照
              </Button>
              {!!issues && (
                <Button type="link" size="small" onClick={showIssues}>
                  核对清单（{issues}）
                </Button>
              )}
            </Flex>
          </Flex>
        }
      />
    </>
  );
}
