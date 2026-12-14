import { MinusCircleOutlined, PlusOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { AutoComplete, Form, Input, InputNumber, type InputProps, type InputRef } from "antd";
import { useRef, type Ref } from "react";

import { defaultReimbursementFormNo } from "../../../../domain/reimbursementFormNo";
import { FormFieldLabel } from "../../../components/ui";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { MobileFundingBookField } from "./MobileFundingBookField";
import { isWorkflowPhone } from "./workflowScan";

function ReimbursementNumberInput({ value, onScroll, ...props }: InputProps & { ref?: Ref<InputRef> }) {
  const highlights = useRef<HTMLSpanElement>(null);
  const text = typeof value === "string" ? value : "";
  return (
    <div className="workflow-reimbursement-number">
      <Input
        {...props}
        value={value}
        onScroll={(event) => {
          if (highlights.current) highlights.current.scrollLeft = event.currentTarget.scrollLeft;
          onScroll?.(event);
        }}
      />
      <span aria-hidden="true" className="workflow-reimbursement-number-highlight" ref={highlights}>
        {text.includes("*") &&
          text.split(/(\*+)/).map((part, index) => (
            <span
              key={index}
              className={part.startsWith("*") ? "workflow-reimbursement-number-placeholder" : undefined}
            >
              {part}
            </span>
          ))}
      </span>
    </div>
  );
}

/** Shared by return registration and later reimbursement recording. */
export function ReimbursementFormFields({
  options,
  loading,
}: {
  options: { label: string; value: string }[];
  loading: boolean;
}) {
  const narrow = useIsMobileLayout();
  const mobile = narrow || isWorkflowPhone();
  return (
    <div className="workflow-reimbursement-fields">
      <Form.List name="reimbursementForms">
        {(fields, { add, remove }) => (
          <>
            {fields.map(({ key, name, ...restField }) => (
              <div className="workflow-reimbursement-row" key={key}>
                <Form.Item {...restField} name={[name, "fundingBookNo"]} label="经费本编号">
                  {mobile ? (
                    <MobileFundingBookField options={options} loading={loading} />
                  ) : (
                    <AutoComplete
                      allowClear
                      options={options}
                      notFoundContent={loading ? "正在读取最新版实验申请汇总表…" : undefined}
                      popupMatchSelectWidth={false}
                      placeholder="选择或输入经费本编号"
                    />
                  )}
                </Form.Item>
                <Form.Item
                  {...restField}
                  name={[name, "formNo"]}
                  label={
                    <FormFieldLabel
                      label="报销单号"
                      helpLabel="报销单号生成说明"
                      help="请按原单核对年份，并用实际月份和流水号替换星号。"
                    />
                  }
                  rules={[
                    { required: true, whitespace: true, message: "请填写报销单号" },
                    { pattern: /^[^*]*$/, message: "请替换报销单号中的 *" },
                  ]}
                >
                  <ReimbursementNumberInput placeholder="报销单号" />
                </Form.Item>
                <Form.Item
                  {...restField}
                  name={[name, "amount"]}
                  label="金额（元）"
                  rules={[{ required: true, message: "请填写金额" }]}
                >
                  <InputNumber controls={false} min={0} precision={2} placeholder="金额（元）" />
                </Form.Item>
                <Button
                  className="workflow-reimbursement-remove"
                  aria-label={`删除第 ${name + 1} 行报销单`}
                  danger
                  icon={<MinusCircleOutlined aria-hidden />}
                  type="text"
                  onClick={() => remove(name)}
                />
              </div>
            ))}
            <Form.Item>
              <Button
                block
                icon={<PlusOutlined aria-hidden />}
                type="dashed"
                onClick={() => add({ formNo: defaultReimbursementFormNo(), amount: undefined, fundingBookNo: "" })}
              >
                添加报销单号
              </Button>
            </Form.Item>
          </>
        )}
      </Form.List>
    </div>
  );
}
