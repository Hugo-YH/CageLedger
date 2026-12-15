import { Card, Flex, Typography, theme } from "antd";
import { useMemo, useState, type ReactNode } from "react";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ModalPresence } from "../../../components/ui";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { HusbandryHighlights } from "./HusbandryHighlights";
import { DistributionCard, TrendCard } from "./HusbandryPlots";
import { HusbandryDetails, type DetailMode } from "./HusbandryDetails";
import { count, coverage, namedGroups, numberOf, overviewRows, trendPoints } from "./model";

function Registration({ row }: { row: ReportRow }) {
  const { token } = theme.useToken();
  const { complete, partial, empty } = coverage(row);
  const parts = [
    { label: "完整", value: complete, color: token.colorSuccess },
    { label: "部分", value: partial, color: token.colorWarning },
    { label: "无登记", value: empty, color: token.colorFill },
  ];
  return (
    <div className="husbandry-coverage">
      <div className="husbandry-band" aria-hidden="true">
        {parts.map((p) => (p.value > 0 ? <span key={p.label} style={{ flex: p.value, background: p.color }} /> : null))}
      </div>
      <Flex wrap justify="space-between" gap={4} className="husbandry-caption">
        {parts.map((p) => (
          <span key={p.label}>
            {p.label} {p.value} 天
          </span>
        ))}
      </Flex>
    </div>
  );
}

function FacilitySummary({ rows, choose }: { rows: ReportRow[]; choose: (facility: string) => void }) {
  return (
    <Card size="small" title={rows.length > 1 ? "设施对比" : "设施概况"}>
      {rows.map((row) => (
        <div className="husbandry-facility" key={row.facility}>
          <Typography.Text strong>{row.facilityName}</Typography.Text>
          {Object.entries({
            cages: "期末已知笼数",
            recordedAvgCages: "登记日均笼数",
            cageDays: "已知笼日",
            registered: "期末登记只数",
            iacucCount: "期内在养伦理数",
          }).map(([key, label]) => (
            <div key={key}>
              <div className="husbandry-caption">{label}</div>
              {count(numberOf(row, key))}
            </div>
          ))}
          <Registration row={row} />
          {row.facility && row.facility !== "all" && rows.length > 1 ? (
            <Button
              type="link"
              size="small"
              className="husbandry-choose"
              aria-label={"查看" + row.facilityName}
              onClick={() => choose(String(row.facility))}
            >
              查看
            </Button>
          ) : null}
        </div>
      ))}
      <div className="husbandry-caption">
        期末登记只数仅汇总已填只数的表。伦理数按当前范围去重，跨设施项目只计一次。
      </div>
    </Card>
  );
}

interface Props {
  report: HusbandryReport;
  facility?: string;
  visible: boolean;
  navigation: ReactNode;
  choose: (facility: string) => void;
  showIssues: () => void;
}
export function HusbandryOverview({ report, facility, visible, navigation, choose, showIssues }: Props) {
  const [secondary, setSecondary] = useState(false);
  const [bySpecies, setBySpecies] = useState(facility === "bioisland");
  const [details, setDetails] = useState<DetailMode>();
  const { total, facilities, months } = useMemo(() => overviewRows(report, facility), [report, facility]);
  const points = useMemo(() => trendPoints(report, months, secondary), [report, months, secondary]);
  const groups = useMemo(
    () => namedGroups(bySpecies ? report.charts.species : report.charts.rooms),
    [report.charts, bySpecies],
  );
  const annual = report.period.length === 4;
  if (!total) return navigation;
  return (
    <>
      <HusbandryHighlights
        report={report}
        total={total}
        showRules={() => setDetails("rules")}
        showIssues={showIssues}
      />
      {navigation}
      {visible && (
        <>
          <div className="husbandry-plots">
            <TrendCard
              points={points}
              annual={annual}
              average={numberOf(total, "recordedAvgCages")}
              selected={secondary}
              onSwitch={setSecondary}
              onDetails={() => setDetails("trend")}
            />
            <DistributionCard
              groups={groups}
              selected={bySpecies}
              onSwitch={setBySpecies}
              onDetails={() => setDetails("distribution")}
            />
          </div>
          <FacilitySummary rows={facilities} choose={choose} />
        </>
      )}
      <ModalPresence>
        {details ? (
          <HusbandryDetails
            report={report}
            total={total}
            points={points}
            secondary={secondary}
            groups={groups}
            bySpecies={bySpecies}
            mode={details}
            onClose={() => setDetails(undefined)}
          />
        ) : null}
      </ModalPresence>
    </>
  );
}
