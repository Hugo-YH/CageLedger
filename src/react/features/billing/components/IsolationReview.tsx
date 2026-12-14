import { Alert, Flex, Input, InputNumber } from "antd";
import { useState } from "react";
import type { ReportRow } from "../../../../contracts/husbandry";
import { useReviewIsolation } from "../../../api/husbandry";
import { DateInput } from "../../../components/ui";
import { Modal } from "../../../components/ui/Modal";
import { ResponsiveSelect } from "../../../components/ui/ResponsiveSelect";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";

export function IsolationReview({ row, asOf, close }: { row: ReportRow; asOf: string; close: () => void }) {
  const review = useReviewIsolation();
  const feedback = useOperationFeedback();
  const remaining = Number(row.remaining);
  const [kind, setKind] = useState("继续隔离");
  const [quantity, setQuantity] = useState<number | null>(remaining);
  const [date, setDate] = useState(asOf);
  const [notes, setNotes] = useState("");
  const continued = kind === "继续隔离";
  const count = continued ? remaining : quantity;
  const eligible =
    date >= String(row.earliest) &&
    date <= asOf &&
    count != null &&
    count > 0 &&
    count <= remaining &&
    (kind !== "其他" || notes.trim().length > 0);
  function submit() {
    if (!eligible || !count || review.isPending) return;
    review.mutate(
      { sourceId: String(row.sourceId), revision: String(row.revision), date, kind, quantity: count, notes },
      {
        onSuccess: () => {
          feedback.success("已记录隔离去向", `${row.batchNo} · ${kind} ${count} 只`);
          close();
        },
      },
    );
  }
  return (
    <Modal
      open
      title="核对隔离兔差额"
      onCancel={() => {
        if (!review.isPending) close();
      }}
      onOk={submit}
      okText="确认登记"
      confirmLoading={review.isPending}
      okButtonProps={{ disabled: !eligible }}
    >
      <Flex vertical gap="middle">
        <strong>
          {row.batchNo} · {row.iacuc} · 剩余 {remaining} 只
        </strong>
        <span>进入饲养间的兔请在数量表关联“购入”。这里只登记剩余动物的实际去向，不计饲养费。</span>
        <DateInput label="核对日期" min={String(row.earliest)} max={asOf} value={date} onChange={setDate} />
        <ResponsiveSelect
          aria-label="隔离去向"
          value={kind}
          options={["继续隔离", "退回", "取材", "死亡", "其他"].map((value) => ({ label: value, value }))}
          onChange={setKind}
        />
        <InputNumber
          aria-label="处置只数"
          min={1}
          max={remaining}
          precision={0}
          disabled={continued}
          value={count}
          onChange={setQuantity}
        />
        <Input.TextArea
          aria-label="去向说明"
          placeholder={kind === "其他" ? "请填写去向说明" : "备注（选填）"}
          maxLength={500}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        {review.isError && <Alert type="error" title={review.error.message} />}
      </Flex>
    </Modal>
  );
}
