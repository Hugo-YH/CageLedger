import { Button, Card, Flex, Table, Typography, type TableColumnsType } from "antd";

import type { AssistantCell, AssistantQueryResult, AssistantTarget } from "../../../contracts/assistant";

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

export function AssistantResults({
  results,
  canLocate,
  locate,
}: {
  results: AssistantQueryResult[];
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
}) {
  return results.map((result, index) => (
    <ResultTable key={index} result={result} canLocate={canLocate} locate={locate} />
  ));
}

function ResultTable({
  result,
  canLocate,
  locate,
}: {
  result: AssistantQueryResult;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
}) {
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
        target && canLocate(target) ? (
          <Button type="link" size="small" onClick={() => void locate(target)}>
            {(target.view === "cages" && target.roomId) || (target.view === "workflow-center" && target.workflowId)
              ? "定位记录"
              : "打开业务页面"}
          </Button>
        ) : null,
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
