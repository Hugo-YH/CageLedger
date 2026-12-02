import { RightOutlined } from "@ant-design/icons";
import { Button, Card, Collapse, Flex, Table, Tag, Typography, theme, type TableColumnsType } from "antd";

import type {
  AssistantCell,
  AssistantFeeGroup,
  AssistantFeeMetric,
  AssistantPersonRole,
  AssistantQueryResult,
  AssistantSummary,
  AssistantTarget,
} from "../../../contracts/assistant";
import { speciesLabel } from "../../../domain/intake";

const yuan = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const feeStatus = new Map([
  ["ready", "已核算"],
  ["partial", "部分金额缺失"],
  ["error", "数据异常"],
  ["no_record", "无记录"],
]);
const feeSource = new Map([
  ["frozen", "结算账单快照"],
  ["live", "数量统计表重新核算"],
]);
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

function formatCell(dataset: string, column: AssistantQueryResult["columns"][number], value: AssistantCell) {
  if (value == null || value === "") return "未提供";
  if (column.type === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return column.type === "money" ? yuan.format(value) : number.format(value);
  if (dataset === "feeding_fee_monthly" && typeof value === "string") {
    if (column.key === "status") return feeStatus.get(value) ?? value;
    if (column.key === "source") return feeSource.get(value) ?? value;
  }
  return String(value);
}

type Navigation = {
  mobile: boolean;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
};

export function AssistantResults({
  results,
  summary,
  hasMessage,
  ...navigation
}: Navigation & { results: AssistantQueryResult[]; summary?: AssistantSummary; hasMessage: boolean }) {
  if (!summary && hasMessage && results.every(({ rows }) => !rows.length)) return null;

  const details = results.filter((result) => {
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

  return (
    <>
      {summary?.kind === "feeding_fee" ? <FeeSummary summary={summary} {...navigation} /> : null}
      {summary?.kind === "current_animals" ? <AnimalsSummary summary={summary} {...navigation} /> : null}
      {details.map((result, index) => (
        <ResultTable key={index} result={result} {...navigation} />
      ))}
    </>
  );
}

function Metrics({ values }: { values: Array<{ label: string; value: string; qualifier?: string }> }) {
  const { token } = theme.useToken();

  return (
    <dl
      style={{
        display: "grid",
        gap: token.marginXS,
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 100px), 1fr))",
        margin: 0,
      }}
    >
      {values.map(({ label, value, qualifier }) => (
        <div key={label}>
          <dt>
            <Typography.Text type="secondary">{label}</Typography.Text>
          </dt>
          <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
            <Typography.Text strong>{value}</Typography.Text>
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

  return (
    <Card size="small" style={{ minWidth: 0 }}>
      <Flex vertical gap={token.marginSM}>
        <Flex vertical gap={token.marginXXS}>
          <Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>
            {byOwner ? "项目饲养费" : `${person}的饲养费`}
          </Typography.Title>
          {personRole ? (
            <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
              {personRoleLabel[personRole]} {person}
            </Typography.Text>
          ) : null}
          <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
            {periodLabel(period.months)}
            {iacuc ? ` · IACUC ${iacuc}` : ""}
          </Typography.Text>
          <Typography.Text type="secondary">
            查询日期 {period.asOf}
            {period.cutoff ? ` · 核算截至 ${period.cutoff}` : ""}
          </Typography.Text>
        </Flex>
        {notes?.map((note, index) => (
          <Typography.Text key={index} type="secondary" style={{ overflowWrap: "anywhere" }}>
            {note}
          </Typography.Text>
        ))}
        {groups.length ? (
          groups.map((group) => (
            <FeeGroup
              key={group.pi}
              group={group}
              showTitle={byOwner || groups.length > 1 || group.pi !== person}
              {...navigation}
            />
          ))
        ) : (
          <Typography.Text>未查到所选月份的饲养费记录。</Typography.Text>
        )}
      </Flex>
    </Card>
  );
}

function FeeGroup({
  group,
  showTitle,
  mobile,
  canLocate,
  locate,
}: Navigation & { group: AssistantFeeGroup; showTitle: boolean }) {
  const { token } = theme.useToken();
  const { amounts, coverage, rows } = group;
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
      {incompleteTotal ? <Typography.Text strong>完整合计待确认。</Typography.Text> : null}
      <Metrics
        values={feeMetrics.map(({ key, label }) => {
          const { completeTotal, knownSubtotal, knownMonths } = amounts[key];
          const amount = completeTotal ?? knownSubtotal;
          return {
            label,
            value: amount == null ? "待核实" : yuan.format(amount),
            qualifier: completeTotal == null && amount != null ? `已知小计 · ${knownMonths} 个月` : undefined,
          };
        })}
      />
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

function AnimalsSummary({
  summary,
  mobile,
  canLocate,
  locate,
}: Navigation & { summary: Extract<AssistantSummary, { kind: "current_animals" }> }) {
  const { token } = theme.useToken();
  const ledger = summary.source === "quantity_sheets";
  const { period, species, iacuc, target, notes, personRole } = summary;

  return (
    <Card size="small" style={{ minWidth: 0 }}>
      <Flex vertical gap={token.marginSM}>
        <Flex vertical gap={token.marginXXS}>
          <Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>
            {summary.person}的{ledger ? "动物数量" : "当前在养数量"}
          </Typography.Title>
          <Typography.Text strong>数据来源 {ledger ? "数量统计表" : "笼位图"}</Typography.Text>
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
        {summary.groups.length ? (
          summary.groups.map((group) => {
            const count = ledger ? group.recordCount : group.activeCages;
            const missing = ledger ? group.missingCount : group.missingCages;
            const unit = ledger ? "张" : "个";
            return (
              <Flex key={group.pi} vertical gap={token.marginXS}>
                {personRole === "owner" || summary.groups.length > 1 || summary.person !== group.pi ? (
                  <Typography.Text strong style={{ overflowWrap: "anywhere" }}>
                    {group.pi
                      ? `${personRole === "owner" ? "项目负责人组合" : "负责人组合"} ${group.pi}`
                      : "未填写项目负责人"}
                  </Typography.Text>
                ) : null}
                <Metrics
                  values={[
                    {
                      label: ledger ? "已登记动物结余" : "已登记动物",
                      value: group.recordedAnimals == null ? "未登记" : `${number.format(group.recordedAnimals)} 只`,
                    },
                    ...(count == null
                      ? []
                      : [{ label: ledger ? "数量统计表" : "在用笼位", value: `${number.format(count)} ${unit}` }]),
                    ...(missing == null
                      ? []
                      : [
                          {
                            label: ledger ? "结余待核对的表" : "未填只数笼位",
                            value: `${number.format(missing)} ${unit}`,
                          },
                        ]),
                  ]}
                />
                {missing ? (
                  <Typography.Text type="secondary">
                    {ledger ? "结余待核对的表未计入已登记动物数量。" : "未填只数的笼位未计入已登记动物数量。"}
                  </Typography.Text>
                ) : null}
              </Flex>
            );
          })
        ) : (
          <Typography.Text>
            {ledger ? "未查到符合范围的数量统计表记录。" : "未查到符合范围的在养记录。"}
          </Typography.Text>
        )}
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

function RecordButton({
  target,
  mobile,
  locate,
  label,
}: Omit<Navigation, "canLocate"> & { target: AssistantTarget; label?: string }) {
  const exact = (target.view === "cages" && target.roomId) || (target.view === "workflow-center" && target.workflowId);
  return (
    <Button
      type="link"
      size="small"
      style={{ minHeight: mobile ? 44 : undefined, alignSelf: "start" }}
      onClick={() => void locate(target)}
    >
      {label ?? (exact ? "定位记录" : "打开业务页面")}
    </Button>
  );
}

function ResultTable({ result, mobile, canLocate, locate }: Navigation & { result: AssistantQueryResult }) {
  const rows = result.rows.map((cells, index) => ({ cells, index, target: result.targets?.[index] }));
  const columns: TableColumnsType<(typeof rows)[number]> = result.columns.map((column) => ({
    key: column.key,
    title: column.label,
    render: (_, row) => (
      <span style={{ overflowWrap: "anywhere" }}>{formatCell(result.dataset, column, row.cells[column.key])}</span>
    ),
  }));
  if (rows.some(({ target }) => target && canLocate(target))) {
    columns.push({
      key: "location",
      title: "操作",
      render: (_, { target }) =>
        target && canLocate(target) ? <RecordButton target={target} mobile={mobile} locate={locate} /> : null,
    });
  }

  return (
    <Card size="small" title={result.label} style={{ minWidth: 0 }}>
      {rows.length ? (
        <Flex vertical gap="small">
          <Table
            aria-label={result.label}
            columns={columns}
            dataSource={rows}
            rowKey="index"
            pagination={false}
            size="small"
            scroll={{ x: "max-content" }}
          />
          {result.nextOffset != null ? (
            <Typography.Text type="secondary">还有更多结果，可继续询问并缩小查询范围。</Typography.Text>
          ) : null}
        </Flex>
      ) : (
        <Typography.Text type="secondary">未找到符合条件的记录。</Typography.Text>
      )}
    </Card>
  );
}
