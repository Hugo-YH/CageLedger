import { Alert, Flex, Typography } from "antd";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";

export function QuantityPurchases({ editor }: { editor: QuantitySheetEditor }) {
  const { purchases, editorRows, draft } = editor;
  if (!purchases) return null;
  const linked = editorRows.flatMap((r, i) => (r.purchase ? [{ link: r.purchase, index: i }] : []));
  if (!linked.length && !purchases.items.length && !purchases.error) return null;
  return (
    <Flex vertical gap={4}>
      {purchases.error && (
        <Alert
          type="warning"
          title="暂时无法核对接收批次，可继续手工登记。"
          action={<Button onClick={() => void purchases.refresh()}>重试</Button>}
        />
      )}
      {linked.map(({ link, index }) => (
        <Flex key={index} wrap align="center" gap="small">
          <Typography.Text strong>第 {index + 1} 行 · 购入</Typography.Text>
          <span>
            {link.batchNo} · {link.receiptDate} 接收 · {link.verified ? "核实" : "预约"} {link.quantity} 只
            {!link.verified ? "（实收待核）" : ""}
          </span>
          <Typography.Text type="secondary">请按实际入驻修改日期和只数</Typography.Text>
          <Button size="small" onClick={() => purchases.remove(index, false)}>
            移除购入
          </Button>
          <Button size="small" onClick={() => purchases.remove(index, true)}>
            保留为手工行
          </Button>
        </Flex>
      ))}
      {purchases.items.length > 0 && (
        <details open={!linked.length}>
          <summary>已接收批次（{purchases.items.length}）</summary>
          {purchases.items.map((item) => {
            const used = linked.some((l) => l.link.sourceId === item.sourceId);
            const available =
              !item.future && !item.ambiguous && !!item.remaining && item.remaining > 0 && Boolean(item.expectedDate);
            return (
              <Flex key={item.sourceId} wrap align="center" gap="small">
                <span>
                  {item.batchNo} · 接收 {item.receiptDate} · 预计入驻 {item.expectedDate || "待核"} ·{" "}
                  {item.verified ? "已核实" : "预约"} {item.quantity ?? "—"} 只
                </span>
                <Typography.Text type="secondary">
                  {item.multiple ? "存在其他数量表，请核对归属。" : ""}
                  {item.issue}
                  {item.future ? " 尚未到期" : ""}
                </Typography.Text>
                {available && (
                  <>
                    <Button size="small" onClick={() => purchases.apply(item, false)}>
                      {used
                        ? "分次带入"
                        : draft.husbandry?.ignoredPurchases?.includes(item.sourceId)
                          ? "恢复带入"
                          : "带入购入"}
                    </Button>
                    <Button size="small" onClick={() => purchases.apply(item, true)}>
                      关联已有购入行
                    </Button>
                  </>
                )}
              </Flex>
            );
          })}
        </details>
      )}
      {purchases.notice && (
        <Typography.Text role="alert" type="warning">
          {purchases.notice}
        </Typography.Text>
      )}
    </Flex>
  );
}
