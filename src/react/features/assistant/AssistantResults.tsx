import { DatabaseOutlined, RightOutlined } from "@ant-design/icons";
import { Card, Collapse, Flex, Tag, Typography, theme } from "antd";
import type { ReactNode } from "react";

import type {
  AssistantEvidence,
  AssistantFeeGroup,
  AssistantFeeMetric,
  AssistantPersonRole,
  AssistantQueryResult,
  AssistantSummary,
} from "../../../contracts/assistant";
import { speciesLabel } from "../../../domain/intake";
import {
  AssistantResultTable,
  RecordButton,
  type AssistantResultNavigation as Navigation,
} from "./AssistantResultTable";
import { feeSource, feeStatus, number, yuan } from "./assistantResultFormatting";

const feeMetrics: Array<{ key: AssistantFeeMetric; label: string }> = [
  { key: "grossAmount", label: "产生饲养费" },
  { key: "supportAmount", label: "单位支持" },
  { key: "payableAmount", label: "应缴饲养费" },
];
const personRoleLabel: Record<AssistantPersonRole, string> = { pi: "项目负责人", owner: "实验负责人" };
const animalSummaryColumns = new Set(["pi", "recordedAnimals", "activeCages", "missingCages"]);

function monthLabel(month: string) {
  const [year, value] = month.split("-");
  return `${year} 年 ${Number(value)} 月`;
}

function monthIndex(month: string) {
  const [year, value] = month.split("-").map(Number);
  return year * 12 + value;
}

function periodLabel(months: string[]) {
  const first = months[0];
  const last = months.at(-1);
  if (!first || !last) return "所选月份";
  if (first === last) return monthLabel(first);
  if (monthIndex(last) - monthIndex(first) === months.length - 1) return `${monthLabel(first)}至${monthLabel(last)}`;
  return months.map(monthLabel).join("、");
}

export function AssistantResults({
  results,
  summary,
  evidence,
  hasMessage,
  ...navigation
}: Navigation & {
  results: AssistantQueryResult[];
  summary?: AssistantSummary;
  evidence?: AssistantEvidence;
  hasMessage: boolean;
}) {
  if (!evidence && !summary && hasMessage && results.every(({ rows }) => !rows.length)) return null;

  const details = results.filter((result) => {
    if (evidence && !result.rows.length && hasMessage) return false;
    if (summary?.kind === "feeding_fee") return result.dataset !== "feeding_fee_monthly";
    if (summary?.kind !== "current_animals") return true;
    if (summary.source === "quantity_sheets") {
      const ledgerDataset = result.dataset === "quantity_sheets" || result.dataset === "quantity_rows";
      return !ledgerDataset || result.rows.length > 0 || summary.groups.length > 0;
    }
    if (result.dataset !== "occupancies") return true;
    return (
      (result.rows.length > 0 || summary.groups.length > 0) &&
      !result.columns.every(({ key }) => animalSummaryColumns.has(key))
    );
  });

  const tables = details.map((result, index) => (
    <AssistantResultTable key={result.page?.token ?? index} initial={result} {...navigation} />
  ));
  const basis = evidence?.basis ? <Typography.Text type="secondary">{evidence.basis}</Typography.Text> : null;
  const collapseTables = evidence?.detailMode === "collapsed";

  return (
    <>
      {summary?.kind === "feeding_fee" ? <FeeSummary summary={summary} {...navigation} /> : null}
      {summary?.kind === "current_animals" ? <AnimalsSummary summary={summary} {...navigation} /> : null}
      {evidence?.missing?.length ? (
        <ul className="assistant-missing" aria-label="待核实事项">
          {evidence.missing.map((reason, index) => (
            <li key={index}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {evidence?.scopeLabels?.length ? (
        <div role="group" className="assistant-scope" aria-label="已应用的查询范围">
          <span>查询范围</span> {evidence.scopeLabels.join(" · ")}
        </div>
      ) : null}
      {collapseTables ? null : tables}
      {basis || (collapseTables && tables.length > 0) ? (
        <Collapse
          ghost
          size="small"
          className="assistant-evidence"
          expandIcon={({ isActive }) => <RightOutlined aria-hidden rotate={isActive ? 90 : undefined} />}
          styles={{ header: { minHeight: navigation.mobile ? 44 : undefined } }}
          items={[
            {
              key: "evidence",
              label: "查看依据",
              children: (
                <Flex vertical gap="small">
                  {basis}
                  {collapseTables ? tables : null}
                </Flex>
              ),
            },
          ]}
        />
      ) : null}
    </>
  );
}

type Metric = { label: string; value: string; qualifier?: string; tone?: "primary" | "warning" };

function Metrics({ values }: { values: Metric[] }) {
  return (
    <dl className="assistant-metrics">
      {values.map(({ label, value, qualifier, tone }) => (
        <div key={label} data-tone={tone}>
          <dt>
            <Typography.Text type="secondary">{label}</Typography.Text>
          </dt>
          <dd>
            <strong>{value}</strong>
            {qualifier ? (
              <>
                <br />
                <Typography.Text type="secondary">{qualifier}</Typography.Text>
              </>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FeeSummary({
  summary,
  ...navigation
}: Navigation & { summary: Extract<AssistantSummary, { kind: "feeding_fee" }> }) {
  const { token } = theme.useToken();
  const { period, groups, person, iacuc, personRole, notes } = summary;
  const byOwner = personRole === "owner";
  const basis = (
    <Flex vertical gap={token.marginXXS}>
      {personRole ? (
        <Typography.Text type="secondary">
          {personRoleLabel[personRole]} {person}
        </Typography.Text>
      ) : null}
      <Typography.Text type="secondary">
        {periodLabel(period.months)}
        {iacuc ? ` · IACUC ${iacuc}` : ""}
      </Typography.Text>
      <Typography.Text type="secondary">
        查询日期 {period.asOf}
        {period.cutoff ? ` · 核算截至 ${period.cutoff}` : ""}
      </Typography.Text>
      {notes?.map((note) => (
        <Typography.Text key={note} type="secondary">
          {note}
        </Typography.Text>
      ))}
    </Flex>
  );

  return (
    <Card size="small" style={{ minWidth: 0 }}>
      <Flex vertical gap={token.marginSM}>
        <Flex vertical gap={token.marginXXS}>
          <Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>
            {byOwner ? "项目饲养费" : `${person}的饲养费`}
            {summary.species ? ` · ${speciesLabel(summary.species)}` : ""}
          </Typography.Title>
        </Flex>
        {groups.length ? (
          groups.map((group) => (
            <FeeGroup
              key={group.pi}
              group={group}
              primaryMetric={summary.feeMetric ?? "grossAmount"}
              basis={groups.length === 1 ? basis : undefined}
              showTitle={byOwner || groups.length > 1 || group.pi !== person}
              {...navigation}
            />
          ))
        ) : (
          <Typography.Text>
            {summary.species
              ? `所选月份没有${speciesLabel(summary.species)}的饲养费记录。`
              : "未查到所选月份的饲养费记录。"}
          </Typography.Text>
        )}
        {groups.length !== 1 ? basis : null}
      </Flex>
    </Card>
  );
}

function FeeGroup({
  group,
  primaryMetric,
  basis,
  showTitle,
  mobile,
  canLocate,
  locate,
}: Navigation & {
  group: AssistantFeeGroup;
  primaryMetric: AssistantFeeMetric;
  basis?: ReactNode;
  showTitle: boolean;
}) {
  const { token } = theme.useToken();
  const { amounts, coverage, rows } = group;
  const metrics = feeMetrics.map(({ key, label }) => {
    const { completeTotal, knownSubtotal, knownMonths } = amounts[key];
    const amount = completeTotal ?? knownSubtotal;
    return {
      key,
      label,
      value: amount == null ? "待核实" : yuan.format(amount),
      qualifier: completeTotal == null && amount != null ? `已知小计 · ${knownMonths} 个月` : undefined,
      tone: completeTotal == null ? ("warning" as const) : undefined,
    };
  });
  const primary = metrics.find(({ key }) => key === primaryMetric) ?? metrics[0];
  const missingMonths = rows.filter(({ status }) => status === "no_record").map(({ month }) => monthLabel(month));
  const partialMonths = rows.filter(({ status }) => status === "partial").length;
  const firstNote = rows.find(({ note }) => note);
  const missingSummary =
    missingMonths.length > 0 && missingMonths.length <= 3
      ? `${missingMonths.join("、")}无记录`
      : `${coverage.noRecordMonths} 个月无记录`;
  const incompleteTotal = feeMetrics.some(
    ({ key }) => amounts[key].completeTotal == null && amounts[key].knownSubtotal != null,
  );
  const sources = [
    `${coverage.recordedMonths}/${coverage.requestedMonths} 个月有记录`,
    coverage.frozenMonths > 0 && `${coverage.frozenMonths} 个月来自账单快照`,
    coverage.liveMonths > 0 && `${coverage.liveMonths} 个月由数量统计表暂算`,
    coverage.noRecordMonths > 0 && missingSummary,
    coverage.errorMonths > 0 && `${coverage.errorMonths} 个月需核查`,
    partialMonths > 0 && `${partialMonths} 个月金额不完整`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Flex vertical gap={token.marginXS}>
      {showTitle ? (
        <Typography.Text strong style={{ overflowWrap: "anywhere" }}>
          负责人组合 {group.pi}
        </Typography.Text>
      ) : null}
      <div className="assistant-headline" data-tone={primary.tone ?? "primary"} aria-label="本次查询金额">
        <span>{primary.label}</span>
        <strong>{primary.value}</strong>
        {primary.qualifier ? <span>{primary.qualifier}</span> : null}
      </div>
      {incompleteTotal ? <span className="assistant-caveat">完整合计待确认。</span> : null}
      <Metrics values={metrics.filter(({ key }) => key !== primary.key)} />
      {basis}
      <Typography.Text type="secondary">{sources}</Typography.Text>
      {firstNote ? (
        <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
          {monthLabel(firstNote.month)} {firstNote.note}
        </Typography.Text>
      ) : null}
      {rows.length ? (
        <Collapse
          size="small"
          expandIcon={({ isActive }) => <RightOutlined aria-hidden rotate={isActive ? 90 : undefined} />}
          styles={{ header: { minHeight: mobile ? 44 : undefined } }}
          items={[
            {
              key: "months",
              label: "逐月明细",
              children: (
                <Flex vertical gap={token.marginSM}>
                  {rows.map((row) => (
                    <Card key={row.month} size="small">
                      <Flex vertical gap={token.marginXS}>
                        <Flex wrap gap={token.marginXXS} align="center">
                          <Typography.Text strong>{monthLabel(row.month)}</Typography.Text>
                          <Tag>{feeStatus.get(row.status)}</Tag>
                        </Flex>
                        {row.source ? (
                          <Typography.Text type="secondary">{feeSource.get(row.source)}</Typography.Text>
                        ) : null}
                        {row.status === "no_record" ? null : (
                          <Metrics
                            values={feeMetrics.map(({ key, label }) => ({
                              label,
                              value: row[key] == null ? "未提供" : yuan.format(row[key]),
                              tone: row[key] == null ? "warning" : undefined,
                            }))}
                          />
                        )}
                        {row.note ? (
                          <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
                            {row.note}
                          </Typography.Text>
                        ) : null}
                        {row.target && canLocate(row.target) ? (
                          <RecordButton {...{ target: row.target, mobile, locate }} />
                        ) : null}
                      </Flex>
                    </Card>
                  ))}
                </Flex>
              ),
            },
          ]}
        />
      ) : null}
    </Flex>
  );
}

type AnimalSummary = Extract<AssistantSummary, { kind: "current_animals" }>;

function ledgerBalance(label: string, unit: "只" | "笼", value: number | null, missing?: number): Metric {
  return {
    label: value != null && missing ? `已登记${unit}数小计` : label,
    value: value == null ? "待核对" : `${number.format(value)} ${unit}`,
    qualifier: missing ? `${number.format(missing)} 张表的${unit}数待核对` : undefined,
    tone: value == null ? "warning" : undefined,
  };
}

function AnimalMetrics({
  group,
  ledger,
  preferCages,
}: {
  group: AnimalSummary["groups"][number];
  ledger: boolean;
  preferCages: boolean;
}) {
  const cages = ledger ? group.recordedCages : group.activeCages;
  const cagesFirst = preferCages || (cages != null && group.recordedAnimals == null);
  let animals: Metric;
  let cageMetric: Metric | undefined;
  if (ledger) {
    animals = ledgerBalance("已登记动物结余", "只", group.recordedAnimals, group.missingCount);
    if (group.recordedCages !== undefined) {
      cageMetric = ledgerBalance("已登记笼数", "笼", group.recordedCages, group.missingCageCount);
    }
  } else {
    animals = {
      label: "已登记动物",
      value: group.recordedAnimals == null ? "未登记" : `${number.format(group.recordedAnimals)} 只`,
      tone: group.recordedAnimals == null ? "warning" : undefined,
    };
    if (cages != null) cageMetric = { label: "在用笼位", value: `${number.format(cages)} 个` };
  }
  const values = [animals];
  if (cageMetric && cagesFirst) values.unshift(cageMetric);
  else if (cageMetric) values.push(cageMetric);
  values[0].tone ??= "primary";
  if (!ledger && group.missingCages != null) {
    values.push({
      label: "未填只数笼位",
      value: `${number.format(group.missingCages)} 个`,
      tone: group.missingCages > 0 ? "warning" : undefined,
    });
  }
  return (
    <>
      <Metrics values={values} />
      {ledger && group.recordCount != null ? (
        <Typography.Text type="secondary">共 {number.format(group.recordCount)} 张数量统计表</Typography.Text>
      ) : null}
      {!ledger && group.missingCages ? (
        <span className="assistant-caveat">未填只数的笼位未计入已登记动物数量。</span>
      ) : null}
    </>
  );
}

function AnimalsSummary({ summary, mobile, canLocate, locate }: Navigation & { summary: AnimalSummary }) {
  const { token } = theme.useToken();
  const ledger = summary.source === "quantity_sheets";
  const { period, species, iacuc, target, notes, personRole } = summary;

  return (
    <Card size="small" style={{ minWidth: 0 }}>
      <Flex vertical gap={token.marginSM}>
        <Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>
          {summary.person}的{summary.countMetric === "cages" ? "饲养笼数" : ledger ? "动物数量" : "当前在养数量"}
        </Typography.Title>
        {summary.groups.length ? (
          summary.groups.map((group) => (
            <Flex key={group.pi} vertical gap={token.marginXS}>
              {personRole === "owner" || summary.groups.length > 1 || summary.person !== group.pi ? (
                <Typography.Text strong style={{ overflowWrap: "anywhere" }}>
                  {group.pi
                    ? `${personRole === "owner" ? "项目负责人组合" : "负责人组合"} ${group.pi}`
                    : "未填写项目负责人"}
                </Typography.Text>
              ) : null}
              <AnimalMetrics group={group} ledger={ledger} preferCages={summary.countMetric === "cages"} />
            </Flex>
          ))
        ) : (
          <Typography.Text>
            {ledger ? "未查到符合范围的数量统计表记录。" : "未查到符合范围的在养记录。"}
          </Typography.Text>
        )}
        <Flex vertical gap={token.marginXXS}>
          <Tag icon={<DatabaseOutlined aria-hidden />} className="assistant-source">
            数据来源 {ledger ? "数量统计表" : "笼位图"}
          </Tag>
          <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
            截至 {period.asOf}
            {period.month ? ` · ${monthLabel(period.month)}` : ""}
            {iacuc ? ` · IACUC ${iacuc}` : ""}
            {species ? ` · ${speciesLabel(species)}` : ""}
            {personRole ? ` · ${personRoleLabel[personRole]}` : ""}
          </Typography.Text>
          {period.recordedThrough && period.recordedThrough !== period.asOf ? (
            <Typography.Text type="secondary">最近记录日期 {period.recordedThrough}</Typography.Text>
          ) : null}
        </Flex>
        {!notes?.length ? (
          <Typography.Text type="secondary">
            {ledger ? "按已保存数量统计表的登记结余汇总。" : "按当前在用的笼位占用记录汇总。"}
          </Typography.Text>
        ) : null}
        {notes?.map((note, index) => (
          <Typography.Text key={index} type="secondary" style={{ overflowWrap: "anywhere" }}>
            {note}
          </Typography.Text>
        ))}
        {target && canLocate(target) ? (
          <RecordButton target={target} mobile={mobile} locate={locate} label={ledger ? "打开数量统计表" : undefined} />
        ) : null}
      </Flex>
    </Card>
  );
}
