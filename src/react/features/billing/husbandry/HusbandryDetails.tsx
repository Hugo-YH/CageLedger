import { Alert, Flex, Tag, Typography } from "antd";
import type { ClosingGroup, HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { DataTable, Drawer } from "../../../components/ui";
import type { TrendPoint } from "./model";
import { count, numberOf } from "./model";

export type DetailMode = "trend" | "distribution" | "rules";
interface Props {
  report: HusbandryReport;
  total: ReportRow;
  points: TrendPoint[];
  secondary: boolean;
  groups: ClosingGroup[];
  bySpecies: boolean;
  mode: DetailMode;
  onClose: () => void;
}

function Breakdown({ groups, bySpecies }: { groups: ClosingGroup[]; bySpecies: boolean }) {
  return (
    <DataTable<ClosingGroup>
      size="small"
      rowKey="name"
      pagination={false}
      dataSource={groups}
      locale={{ emptyText: "本期没有符合筛选条件的数量表" }}
      mobileSummary={["name", "cages", "registered", "missingCages", "derivedCages"]}
      columns={[
        { title: bySpecies ? "动物种类" : "饲养间", dataIndex: "name", key: "name", width: 144 },
        {
          title: "已知笼数",
          dataIndex: "cages",
          key: "cages",
          width: 108,
          align: "right",
          render: (value: number | null) => (value == null ? <Tag color="warning">待补</Tag> : count(value)),
        },
        {
          title: "其中折算",
          dataIndex: "derivedCages",
          key: "derivedCages",
          width: 112,
          align: "right",
          render: count,
        },
        { title: "登记只数", dataIndex: "registered", key: "registered", width: 112, align: "right", render: count },
        {
          title: "待补表数",
          dataIndex: "missingCages",
          key: "missingCages",
          width: 112,
          align: "right",
          render: count,
        },
      ]}
    />
  );
}

function Conversion({ report, total }: Pick<Props, "report" | "total">) {
  const { before, conflicts, islandSpecies } = report.charts;
  const labels = {
    cages: "期末已知笼数",
    cageDays: "已知笼日",
    recordedAvgCages: "登记日均笼数",
    recordedMaxCages: "单日最高笼数",
  };
  const rows = (Object.keys(labels) as (keyof typeof labels)[]).map((key) => ({
    key,
    title: labels[key],
    before: before[key],
    after: numberOf(total, key),
  }));
  return (
    <>
      <Typography.Text type="secondary">
        {total.facilityName} · {report.period} · 截至 {report.asOf}
      </Typography.Text>
      <DataTable
        size="small"
        rowKey="key"
        dataSource={rows}
        pagination={false}
        columns={[
          { title: "指标", key: "title", dataIndex: "title" },
          { title: "折算前", key: "before", dataIndex: "before", align: "right", render: count },
          {
            title: "折算后",
            key: "after",
            dataIndex: "after",
            align: "right",
            render: (value: number | null) => <Typography.Text strong>{count(value)}</Typography.Text>,
          },
        ]}
      />
      {!!total.recordedDays && (
        <Alert
          type="info"
          showIcon
          title={"登记日均 " + count(numberOf(total, "recordedAvgCages")) + " 笼"}
          description={
            count(numberOf(total, "cageDays")) +
            " 笼日 ÷ " +
            total.recordedDays +
            " 个登记日，按原始合计四舍五入取整。年报按全年已知笼日与登记天数计算。"
          }
        />
      )}
      {total.status ? <Typography.Text type="secondary">{total.status}</Typography.Text> : null}
      {!!conflicts && (
        <Alert type="warning" showIcon title={conflicts + " 条记录的原表笼数与只数不一致，请在数据核对清单查看。"} />
      )}
      {islandSpecies.length > 0 && (
        <>
          <Typography.Text strong>生物岛 · {report.asOf} 结余</Typography.Text>
          <Breakdown groups={islandSpecies} bySpecies />
        </>
      )}
      <Typography.Text>
        折算前取数量表原登记笼数。生物岛已识别的非豚鼠按每日结余只数折算，一只一笼。手填笼数与只数不一致时以只数为准，并提示核对。豚鼠只计实登笼数，缺填仍统计只数。
      </Typography.Text>
      <Typography.Text>
        珠江新城沿用原表笼数。物种不明或只数未知时不折算。已录入数量表的检疫间正常统计，隔离兔另列。折算不修改数量表、月末确认或饲养费。
      </Typography.Text>
      <Typography.Text type="secondary">
        期末登记只数仅计已填数据，期末已确认只数按已确认的 IACUC 数量表汇总。缺报留空，明确登记的 0 参与计算。
      </Typography.Text>
    </>
  );
}

export function HusbandryDetails({ report, total, points, secondary, groups, bySpecies, mode, onClose }: Props) {
  const annual = report.period.length === 4;
  const title =
    mode === "rules"
      ? "折算前后对照"
      : mode === "distribution"
        ? (bySpecies ? "动物种类" : "饲养间") + "期末分布"
        : annual
          ? "逐月明细"
          : secondary
            ? "周五与月末明细"
            : "每日笼数明细";
  return (
    <Drawer title={title} open onClose={onClose} size={660}>
      <Flex vertical gap={16}>
        {mode === "rules" ? (
          <Conversion report={report} total={total} />
        ) : (
          <>
            <Typography.Text type="secondary">
              {total.facilityName} · {report.period} · 截至 {report.asOf} · 缺报时仅计已知小计
            </Typography.Text>
            {mode === "distribution" ? (
              <Breakdown groups={groups} bySpecies={bySpecies} />
            ) : (
              <DataTable<TrendPoint>
                size="small"
                rowKey="slot"
                pagination={false}
                dataSource={points}
                mobileSummary={["label", "value", "status", "derived"]}
                columns={[
                  { title: annual ? "月份" : "日期", dataIndex: "label", key: "label" },
                  {
                    title: annual ? (secondary ? "月末笼数" : "登记日均笼数") : "已知笼数",
                    dataIndex: "value",
                    key: "value",
                    align: "right",
                    render: count,
                  },
                  ...(!annual
                    ? [
                        {
                          title: "其中折算",
                          dataIndex: "derived",
                          key: "derived",
                          align: "right" as const,
                          render: count,
                        },
                      ]
                    : []),
                  { title: "登记情况", dataIndex: "status", key: "status" },
                ]}
              />
            )}
          </>
        )}
      </Flex>
    </Drawer>
  );
}
