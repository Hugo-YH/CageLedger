import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import { Form, Typography } from "antd";
import { useId } from "react";
import { FormFieldLabel } from "../../../components/ui/FormFieldLabel";

import type { generateAxisSlotCodes, RackAxisNumberingDraft } from "../model";

const orderOptions = [
  { value: "auto", label: "自动判断" },
  { value: "col-row", label: "列标签在前" },
  { value: "row-col", label: "行标签在前" },
];
const splitHelp = "单字符标签可连写，例如 ABCD 或 6543。多字符标签用空格或逗号分隔，例如 AA, AB。";
const orderHelp = "自动判断时，一轴为字母、另一轴为数字，字母排在前。其余情况列标签排在前。";

export function RackAxisFields({
  draft,
  result,
  onChange,
}: {
  draft: RackAxisNumberingDraft;
  result?: ReturnType<typeof generateAxisSlotCodes>;
  onChange: (draft: RackAxisNumberingDraft) => void;
}) {
  const splitHelpId = useId();
  const orderId = useId();
  const orderHelpId = useId();
  const { preview, codeError } = result ?? {};

  return (
    <Form component={false} layout="vertical">
      <span id={splitHelpId} className="app-visually-hidden">
        {splitHelp}
      </span>
      <span id={orderHelpId} className="app-visually-hidden">
        {orderHelp}
      </span>
      <AxisInput
        label="从上到下的行标签"
        value={draft.rowLabels}
        splitHelpId={splitHelpId}
        error={result?.rowError}
        onChange={(rowLabels) => onChange({ ...draft, rowLabels })}
      />
      <AxisInput
        label="从左到右的列标签"
        value={draft.colLabels}
        splitHelpId={splitHelpId}
        error={result?.colError}
        onChange={(colLabels) => onChange({ ...draft, colLabels })}
      />
      <Form.Item label={<FormFieldLabel label="编号拼接顺序" help={orderHelp} />} htmlFor={orderId}>
        <Select<RackAxisNumberingDraft["order"]>
          id={orderId}
          aria-label="编号拼接顺序"
          aria-describedby={orderHelpId}
          value={draft.order}
          options={orderOptions}
          onChange={(order) => onChange({ ...draft, order })}
        />
      </Form.Item>
      <div role="status">
        {codeError ? <Typography.Text type="danger">{codeError}</Typography.Text> : null}
        {preview ? (
          <>
            <Typography.Text strong>编号预览</Typography.Text>
            <div>
              左上角 {preview.first} · 右下角 {preview.last}
            </div>
          </>
        ) : null}
      </div>
    </Form>
  );
}

function AxisInput({
  label,
  value,
  splitHelpId,
  error,
  onChange,
}: {
  label: string;
  value: string;
  splitHelpId: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const inputId = useId();
  const errorId = useId();
  const visibleError = value ? error : undefined;

  return (
    <Form.Item
      label={<FormFieldLabel label={label} help={splitHelp} />}
      htmlFor={inputId}
      required
      validateStatus={visibleError ? "error" : undefined}
      help={visibleError ? <span id={errorId}>{visibleError}</span> : undefined}
    >
      <Input
        id={inputId}
        aria-label={label}
        aria-required="true"
        aria-invalid={Boolean(visibleError)}
        aria-describedby={visibleError ? `${splitHelpId} ${errorId}` : splitHelpId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Form.Item>
  );
}
