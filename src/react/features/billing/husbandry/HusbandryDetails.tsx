import { Alert, Flex, Tag, Typography } from "antd";
import type { ClosingGroup, HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { DataTable, Drawer } from "../../../components/ui";
import { share, type Drill } from "./load";
import type { TrendPoint } from "./model";
import { count, numberOf } from "./model";

export type DetailMode = "trend" | "distribution" | "rules" | "peak";
interface Props {
  report: HusbandryReport;
  total: ReportRow;
  points: TrendPoint[];
  secondary: boolean;
  animals: boolean;
  chooseMonth: (month: string) => void;
  groups: ClosingGroup[];
  bySpecies: boolean;
  mode: DetailMode;
  drill: Drill;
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

export function HusbandryDetails({
  report,
  total,
  points,
  secondary,
  animals,
  chooseMonth,
  drill,
  groups,
  bySpecies,
  mode,
  onClose,
}: Props) {
  const annual = report.period.length === 4;
  if (mode === "peak") {
    const day = String(total.recordedMaxDate);
    const rows = report.charts.peakRooms
      .map((room, id) => ({
        ...room,
        id,
        measure: room.scopePeakCages == null ? null : share(room.scopePeakCages, numberOf(total, "recordedMaxCages")),
      }))
      .sort((a, b) => (b.scopePeakCages ?? -1) - (a.scopePeakCages ?? -1));
    return (
      <Drawer open title="高峰日房间构成" onClose={onClose} size={706}>
        <Flex vertical gap="middle">
          <Typography.Text strong>
            {day} · 已知 {count(numberOf(total, "recordedMaxCages"))} 笼
          </Typography.Text>
          <Typography.Text>{report.insights.peak}</Typography.Text>
          <Typography.Text type="secondary">
            先按同一日期汇总各房间，再选已知笼数最高的一天。并列时取最早一天。占比仅按当天已知笼数计算。点房间可核对当月项目。
          </Typography.Text>
          <DataTable
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={rows}
            mobileSummary={["roomName", "facilityName", "scopePeakCages", "measure", "scopePeakMissing"]}
            columns={[
              { key: "facilityName", dataIndex: "facilityName", title: "设施", width: 112 },
              {
                key: "roomName",
                dataIndex: "roomName",
                title: "饲养间",
                width: 192,
                render: (name: string, row) =>
                  row.roomId ? (
                    <Button
                      type="link"
                      size="small"
                      onClick={() => {
                        onClose();
                        if (annual) chooseMonth(day.slice(0, 7));
                        drill("roomId", row.roomId);
                      }}
                    >
                      {name || "查看项目"}
                    </Button>
                  ) : (
                    name || "房间待核"
                  ),
              },
              {
                key: "scopePeakCages",
                dataIndex: "scopePeakCages",
                title: "当日笼数",
                width: 112,
                align: "right",
                render: count,
              },
              {
                key: "measure",
                dataIndex: "measure",
                title: "占比",
                width: 96,
                align: "right",
                render: (value: number | null) => (value == null ? "—" : value.toFixed(1) + "%"),
              },
              { key: "scopePeakMissing", dataIndex: "scopePeakMissing", title: "缺报表数", width: 112, align: "right" },
            ]}
          />
        </Flex>
      </Drawer>
    );
  }
  const title =
    mode === "rules"
      ? "折算前后对照"
      : mode === "distribution"
        ? (bySpecies ? "动物种类" : "饲养间") + "期末分布"
        : annual
          ? "逐月明细"
          : secondary
            ? "周五与月末明细"
            : animals
              ? "每日只数明细"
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
                  {
                    title: annual ? "月份" : "日期",
                    dataIndex: "label",
                    key: "label",
                    render: (label: string, point) =>
                      annual ? (
                        <Button
                          type="link"
                          size="small"
                          aria-label={"查看" + label + "月报"}
                          onClick={() => {
                            onClose();
                            chooseMonth(report.period + "-" + point.slot.padStart(2, "0"));
                          }}
                        >
                          {label}
                        </Button>
                      ) : (
                        label
                      ),
                  },
                  {
                    title: animals
                      ? annual
                        ? secondary
                          ? "月末登记只数"
                          : "登记日均只数"
                        : "登记只数"
                      : annual
                        ? secondary
                          ? "月末笼数"
                          : "登记日均笼数"
                        : "已知笼数",
                    dataIndex: "value",
                    key: "value",
                    align: "right",
                    render: count,
                  },
                  ...(!annual && !animals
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
