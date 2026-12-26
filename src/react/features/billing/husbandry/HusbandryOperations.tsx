import { Alert, Card, Flex, Typography, theme } from "antd";
import type { HusbandryReport, ReportRow } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { count, coverage, numberOf } from "./model";

type Props = { total: ReportRow; open: (name: string) => void };

function Registration({ row, animals = false }: { row: ReportRow; animals?: boolean }) {
  const { token } = theme.useToken();
  const { complete, partial, empty } = coverage(row, animals);
  const parts = [
    { label: "完整", value: complete, color: token.colorSuccess },
    { label: "部分", value: partial, color: token.colorWarning },
    { label: "无登记", value: empty, color: token.colorFill },
  ];
  return (
    <div>
      <Flex justify="space-between" align="center" wrap gap="small">
        <Typography.Text strong>{animals ? "只数" : "笼数"}登记</Typography.Text>
        <span className="husbandry-caption">
          完整 {complete} / {row.calendarDays} 天
        </span>
      </Flex>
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

export function ReportQuality({ report, total, open }: Props & { report: HusbandryReport }) {
  const { conflicts, islandSpecies } = report.charts;
  const pig = islandSpecies.find((row) => row.name === "豚鼠" && row.missingCages);
  const warnings = [];
  if (pig)
    warnings.push(
      "生物岛豚鼠" +
        (pig.registered == null ? "" : "已登记 " + count(pig.registered) + " 只，") +
        pig.missingCages +
        " 张表待补笼数。",
    );
  if (Number(total.missingCages) > (pig?.missingCages ?? 0))
    warnings.push("期末缺笼数 " + total.missingCages + " 张。");
  if (conflicts) warnings.push(conflicts + " 条原表笼数与只数不一致，已按只数折算。");
  if (total.duplicateSheets) warnings.push("疑似重复 " + total.duplicateSheets + " 张，已保留原登记。");
  return (
    <Card
      size="small"
      title="记录完整性"
      className="husbandry-chart"
      extra={
        <Button size="small" type="link" onClick={() => open("issues")}>
          查看待核项
        </Button>
      }
    >
      <Flex vertical gap="middle">
        <Registration row={total} />
        <Registration row={total} animals />
        <div className="husbandry-observation">
          <strong>期末只数确认</strong>
          {total.closingSheets ? (
            <div>
              共 {total.closingSheets} 张表，已确认 {total.confirmedSheets} 张，待核 {total.missingAnimals} 张。
            </div>
          ) : (
            <div>截止月没有数量表，期末存栏留空。</div>
          )}
        </div>
        {!!warnings.length && <Alert title={warnings.join("")} type="warning" showIcon />}
        <div className="husbandry-caption">
          已有表都能算出该项结余的日期计为完整。结余可能沿用前一天，无法证明当天已盘点，也不覆盖未建表的项目。
        </div>
        <Flex gap="small" wrap>
          <Button size="small" onClick={() => open("daily")}>
            查逐日登记
          </Button>
          <Button size="small" onClick={() => open("projects")}>
            查项目确认
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}

function Measures({ row, fields }: { row: ReportRow; fields: Record<string, string> }) {
  return (
    <dl className="husbandry-measures">
      {Object.entries(fields).map(([key, label]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd>{count(numberOf(row, key))}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Deliveries({ total, open }: Props) {
  const unknown = Number(total.unquantifiedDeliveries);
  const conflicts = Number(total.deliveryMismatches);
  return (
    <Card
      size="small"
      className="husbandry-chart"
      title="到货与入驻"
      extra={
        <Button type="link" size="small" onClick={() => open("deliveries")}>
          到货明细
        </Button>
      }
    >
      <Flex gap="middle" vertical>
        <div>
          本期 <strong>{total.deliveryOrders}</strong> 张预约单，共 <strong>{total.deliveryCount}</strong> 笔到货。其中{" "}
          {total.openDeliveries} 笔所属订单尚未收齐。
        </div>
        <Measures
          row={total}
          fields={{ delivered: "已知到货（只）", received: "核实接收（只）", moved: "关联购入（只）" }}
        />
        {(unknown > 0 || conflicts > 0) && (
          <Alert
            type="warning"
            showIcon
            title={
              [unknown && unknown + " 笔缺实收只数", conflicts && conflicts + " 笔现场登记与核实不符"]
                .filter(Boolean)
                .join("，") + "。"
            }
          />
        )}
        <div className="husbandry-caption">
          到货以每次实收为准，缺登记时只取核实量。核实接收仅含已收齐订单，关联购入按入驻日统计，可能来自往期。三项不能直接相减。
        </div>
        <Flex wrap justify="space-between" align="center" gap="small">
          <span>
            期末接收待核 <strong>{total.arrivalIssues}</strong> 笔
          </span>
          <Button size="small" onClick={() => open("arrivals")}>
            核对接收与入驻
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}

export function Movements({ total, open }: Props) {
  return (
    <Card
      size="small"
      className="husbandry-chart"
      title="数量表增减"
      extra={
        <Button type="link" size="small" onClick={() => open("species")}>
          按种类看增减
        </Button>
      }
    >
      <Flex vertical gap="middle">
        <div>
          共 <strong>{total.sheetCount}</strong> 张数量表，其中 <strong>{total.movementSheets}</strong> 张按只记录增减，
          {total.uncategorizedSheets} 张有增减项待核。
        </div>
        <Measures
          row={total}
          fields={{
            purchased: "购入（只）",
            split: "分笼（只）",
            transferIn: "转入（只）",
            sampled: "取材（只）",
            deaths: "死亡（只）",
            transferOut: "转出（只）",
          }}
        />
        <div className="husbandry-caption">
          只累计按只登记且类型明确的变动。分笼不推算出生数，转入和转出可能是同一笔调拨。购入包含未关联接收记录的登记。
        </div>
      </Flex>
    </Card>
  );
}
