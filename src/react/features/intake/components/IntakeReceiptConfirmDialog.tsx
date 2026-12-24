import { Alert, Flex, Form, Typography } from "antd";
import { memo, useCallback, useId, useRef, useState } from "react";

import type { IntakeBatchListItem } from "../../../api/contracts";
import { DateInput, Modal } from "../../../components/ui";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import type { useIntakeBatchActions } from "../hooks/useIntakeBatchActions";
import { arrivalDraft, reviewArrival, validReceiptDate } from "./intakeReceipt";

function receiptRow(item: IntakeBatchListItem) {
  return {
    item,
    date: validReceiptDate(item.intakeDate) ? item.intakeDate : "",
    draft: arrivalDraft(item),
  };
}

type Row = ReturnType<typeof receiptRow>;

export function IntakeReceiptConfirmDialog({
  items,
  pending,
  error,
  blocked,
  onClose,
  onConfirm,
}: {
  items: IntakeBatchListItem[];
  pending: boolean;
  error: string;
  blocked: boolean;
  onClose: () => void;
  onConfirm: ReturnType<typeof useIntakeBatchActions>["receive"];
}) {
  const [rows, setRows] = useState(() => items.map(receiptRow));
  const update = useCallback((row: Row) => {
    setRows((current) => current.map((old) => (old.item.id === row.item.id ? row : old)));
  }, []);
  const busy = useRef(false);
  const ready =
    !blocked &&
    rows.every(
      ({ item, date, draft }) =>
        validReceiptDate(date) && (draft ? Boolean(reviewArrival(draft).note) : item.receivedQuantity == null),
    );
  async function confirm() {
    if (!ready || pending || busy.current) return;
    busy.current = true;
    try {
      const dates = Object.fromEntries(rows.map(({ item, date }) => [item.id, date]));
      const arrivals = Object.fromEntries(
        rows.flatMap(({ item, draft }) => {
          const arrival = draft && reviewArrival(draft).arrival;
          return arrival ? [[item.id, arrival] as const] : [];
        }),
      );
      if (Object.keys(arrivals).length) await onConfirm(dates, arrivals);
      else await onConfirm(dates);
    } finally {
      busy.current = false;
    }
  }
  return (
    <Modal
      open
      title="确认实际接收日期"
      aria-label="确认实际接收日期"
      width={680}
      closable={!pending}
      keyboard={!pending}
      mask={{ closable: !pending }}
      onCancel={onClose}
      footer={
        <Flex justify="end" gap={8}>
          <Button disabled={pending} onClick={onClose}>
            {blocked ? "返回列表重新选择" : "取消"}
          </Button>
          <Button
            aria-label="确认已接收"
            type="primary"
            loading={pending}
            disabled={!ready}
            onClick={() => void confirm()}
          >
            确认已接收
          </Button>
        </Flex>
      }
    >
      <Flex data-feature="intake" vertical gap={12}>
        <Typography.Text>
          共 {items.length} 个批次。请核对实际到货日期，原预约日期保持不变。
          {rows.some(({ draft }) => draft) &&
            "只数默认全部到货，分次到货请改填本次实收只数。可任取本轮笼卡，无需扫码。"}
        </Typography.Text>
        <Form component={false} layout="vertical">
          <div className="intake-receipt-rows">
            {rows.map((row) => (
              <ReceiptRow key={row.item.id} row={row} disabled={pending || blocked} update={update} />
            ))}
          </div>
        </Form>
        {error ? <Alert type="error" showIcon title={error} /> : null}
      </Flex>
    </Modal>
  );
}

const ReceiptRow = memo(function ReceiptRow({
  row,
  disabled,
  update,
}: {
  row: Row;
  disabled: boolean;
  update: (row: Row) => void;
}) {
  const { item, draft, date } = row;
  const result = draft && reviewArrival(draft);
  const dateId = useId();
  return (
    <section className="intake-receipt-row" data-counts={Boolean(draft)} aria-label={item.batchNo}>
      <Flex vertical className="intake-receipt-batch">
        <Typography.Text strong>{item.batchNo}</Typography.Text>
        <Typography.Text type="secondary">{item.roomName || "—"}</Typography.Text>
        {draft && (
          <Typography.Text>
            待收 {draft.quantity} 只 · 本轮 {draft.cards} 张
          </Typography.Text>
        )}
      </Flex>
      <Form.Item label="实际接收日期" htmlFor={dateId} required>
        <DateInput
          id={dateId}
          label={`${item.batchNo} 实际接收日期`}
          value={date}
          required
          disabled={disabled}
          onChange={(value) => update({ ...row, date: value })}
        />
      </Form.Item>
      {draft && result ? (
        <>
          <QuantityField
            batch={item.batchNo}
            value={draft.actual}
            disabled={disabled}
            error={result.quantityError}
            onChange={(actual) => update({ ...row, draft: { ...draft, actual } })}
          />
          {result.note && (
            <Typography.Text className="intake-receipt-note" role="status">
              {result.note}
            </Typography.Text>
          )}
        </>
      ) : item.receivedQuantity != null ? (
        <Alert className="intake-receipt-note" type="error" title="剩余只数或本轮笼卡数异常，请返回列表核对。" />
      ) : null}
    </section>
  );
});

function QuantityField({
  batch,
  value,
  disabled,
  error,
  onChange,
}: {
  batch: string;
  value: string;
  disabled: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Form.Item
      label="本次实收只数"
      htmlFor={id}
      required
      validateStatus={error ? "error" : undefined}
      help={
        error ? (
          <span id={`${id}-error`} role="alert">
            {error}
          </span>
        ) : undefined
      }
    >
      <Input
        id={id}
        aria-label={`${batch} 本次实收只数`}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        required
        inputMode="numeric"
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Form.Item>
  );
}
