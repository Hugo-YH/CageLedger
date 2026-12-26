import { Card, Empty, Typography } from "antd";
import { useMemo, useState, type ReactNode } from "react";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ModalPresence } from "../../../components/ui";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { HusbandryHighlights } from "./HusbandryHighlights";
import { Deliveries, Movements, ReportQuality } from "./HusbandryOperations";
import { HusbandryService } from "./HusbandryService";
import { DistributionCard, TrendCard } from "./HusbandryPlots";
import { HusbandryDetails, type DetailMode } from "./HusbandryDetails";
import type { Drill } from "./load";
import { count, namedGroups, numberOf, overviewRows, trendPoints } from "./model";

function FacilitySummary({ rows, choose }: { rows: ReportRow[]; choose: (facility: string) => void }) {
  const individual = rows.filter((row) => row.facility !== "all");
  if (individual.length < 2) return null;
  return (
    <Card size="small" title="分设施对照">
      {individual.map((row) => (
        <div className="husbandry-facility" key={row.facility}>
          <Typography.Text strong>{row.facilityName}</Typography.Text>
          {Object.entries({
            cageDays: "已知笼日",
            animalDays: "已知只日",
            recordedAvgCages: "登记日均笼数",
            recordedAvgAnimals: "登记日均只数",
            iacucCount: "在养伦理数",
            completeDays: "笼数完整天数",
            delivered: "已知到货只数",
          }).map(([key, label]) => (
            <div key={key}>
              <div className="husbandry-caption">{label}</div>
              {count(numberOf(row, key))}
            </div>
          ))}
          {row.facility ? (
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
      <div className="husbandry-caption">日均值按各设施登记天数计算。跨设施的同一伦理项目在合计中只计一次。</div>
    </Card>
  );
}

interface Props {
  report: HusbandryReport;
  facility?: string;
  visible: boolean;
  navigation: ReactNode;
  choose: (facility: string) => void;
  chooseMonth: (month: string) => void;
  drill: Drill;
  open: (name: string) => void;
}
export function HusbandryOverview({ report, facility, visible, navigation, choose, chooseMonth, drill, open }: Props) {
  const [secondary, setSecondary] = useState(false);
  const [animals, setAnimals] = useState(false);
  const [bySpecies, setBySpecies] = useState(facility === "bioisland");
  const [details, setDetails] = useState<DetailMode>();
  const { total, facilities, months } = useMemo(() => overviewRows(report, facility), [report, facility]);
  const points = useMemo(() => trendPoints(report, months, secondary, animals), [report, months, secondary, animals]);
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
        visible={visible}
        showPeak={() => setDetails("peak")}
        showRules={() => setDetails("rules")}
        showIssues={() => open("issues")}
      />
      {navigation}
      {visible && (
        <>
          {total.sheetCount ? (
            <div className="husbandry-plots">
              <TrendCard
                points={points}
                annual={annual}
                animals={animals}
                onAnimals={setAnimals}
                average={numberOf(total, animals ? "recordedAvgAnimals" : "recordedAvgCages")}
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
          ) : (
            <Card size="small">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="所选范围没有数量表，无法计算在养趋势。可切换统计期或重新筛选。"
              />
            </Card>
          )}
          <FacilitySummary rows={facilities} choose={choose} />
          {!!total.sheetCount && (
            <div className="husbandry-pair">
              <HusbandryService report={report} total={total} open={open} drill={drill} />
              <ReportQuality report={report} total={total} open={open} />
            </div>
          )}
          <div className="husbandry-pair">
            <Deliveries total={total} open={open} />
            <Movements total={total} open={open} />
          </div>
        </>
      )}
      <ModalPresence>
        {details ? (
          <HusbandryDetails
            report={report}
            total={total}
            points={points}
            secondary={secondary}
            animals={animals}
            chooseMonth={chooseMonth}
            drill={drill}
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
