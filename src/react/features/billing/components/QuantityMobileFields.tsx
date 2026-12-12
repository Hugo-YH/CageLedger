import { Button, Form, Tag } from "antd-mobile";
import dayjs from "dayjs";
import { useRef, useState } from "react";
import type { InputRef } from "antd";
import { formatPersonNames } from "../../../../domain/personNames";
import { DateInput } from "../../../components/ui/DateInput";
import { ResponsiveInput } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSelect } from "../../../components/ui/ResponsiveSelect";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";
import { quantityAutoFillState } from "../quantitySheetEditorModel";
import { quantityValidationProps } from "../quantityValidation";
import { QuantityFieldError } from "./QuantityFieldError";
import { QuantityIacucValidity } from "./QuantityIacucValidity";

const projectFields = [
  ["project", "项目名称"],
  ["funding", "支撑经费"],
  ["pi", "项目负责人"],
  ["owner", "实验负责人"],
] as const;

// The shared editor owns these controls. Unnamed Form.Items do not render
// the library's required marker, so keep the indicator on their labels.
function requiredLabel(text: string) {
  return (
    <span>
      <span className="quantity-mobile-marker" aria-hidden>
        *
      </span>
      {text}
    </span>
  );
}
export function QuantityMobileFields({
  editor,
  manager,
  onSubmit,
  changeIacuc,
}: {
  editor: QuantitySheetEditor;
  manager: string;
  onSubmit: () => void;
  changeIacuc: (value: string) => void;
}) {
  const { draft, setField, selectedRoom, rooms, iacucLookup, iacucMatch, validationIssues, piHint, previousPi } =
    editor;
  const [showMatches, setShowMatches] = useState(false);
  const matched = iacucMatch?.iacuc.trim().toUpperCase() === draft.iacuc.trim().toUpperCase();
  const matches = showMatches && !matched && draft.iacuc.trim() ? editor.iacucOptions : [];
  return (
    <Form className="quantity-mobile-fields" layout="vertical" aria-label="统计表基本信息" onFinish={onSubmit}>
      <Form.Header>基础信息</Form.Header>
      <Form.Item
        label={requiredLabel("月份")}
        layout="horizontal"
        description={<QuantityFieldError issues={validationIssues} target={{ field: "month" }} />}
      >
        <DateInput
          {...quantityValidationProps(validationIssues, { field: "month" })}
          required
          label="月份"
          value={draft.month}
          max={dayjs().format("YYYY-MM")}
          picker="month"
          onChange={(value) => setField("month", value)}
        />
      </Form.Item>
      <Form.Item
        label={requiredLabel("房间号")}
        layout="horizontal"
        description={<QuantityFieldError issues={validationIssues} target={{ field: "roomId" }} />}
      >
        <ResponsiveSelect<string>
          {...quantityValidationProps(validationIssues, { field: "roomId" })}
          aria-label="房间号"
          aria-required
          placeholder={rooms.length ? "请选择房间号" : "暂无房间"}
          options={rooms.map(({ id, name }) => ({ value: id, label: name }))}
          value={draft.roomId || undefined}
          onChange={editor.chooseRoom}
        />
      </Form.Item>
      <Form.Item>
        <div className="quantity-mobile-staff">
          登记人员 {manager} · 房间管理员 {selectedRoom?.roomManager || (draft.roomId ? "未配置" : "待选房间")}
        </div>
      </Form.Item>
      <Form.Header>项目与伦理</Form.Header>
      <Form.Item
        label={requiredLabel("IACUC 编号")}
        description={
          <>
            <QuantityFieldError issues={validationIssues} target={{ field: "iacuc" }} />
            <QuantityIacucValidity
              code={draft.iacuc}
              month={draft.month}
              match={iacucMatch}
              checked={iacucLookup.checked}
              failed={iacucLookup.failed}
            />
          </>
        }
      >
        <ResponsiveInput
          {...quantityValidationProps(validationIssues, { field: "iacuc" })}
          aria-label="IACUC 编号"
          aria-required
          autoComplete="off"
          placeholder="输入编号，匹配项目"
          value={draft.iacuc}
          onChange={(event) => {
            changeIacuc(event.target.value);
            setShowMatches(true);
          }}
          onFocus={() => setShowMatches(true)}
          onBlur={(event) => void iacucLookup.apply(event.currentTarget.value)}
        />
        {matches.length ? (
          <div className="quantity-mobile-matches" role="group" aria-label="IACUC 匹配项目">
            {matches.map((item, index) => (
              <Button
                key={item.iacuc + index}
                block
                fill="none"
                color="primary"
                onClick={() => {
                  changeIacuc(item.iacuc);
                  setShowMatches(false);
                  void iacucLookup.apply(item.iacuc);
                }}
              >
                {item.iacuc} · {item.project || formatPersonNames(item.pi)}
              </Button>
            ))}
            <Button block fill="none" onClick={() => setShowMatches(false)}>
              收起匹配项目
            </Button>
          </div>
        ) : null}
      </Form.Item>
      {projectFields.map(([field, label]) => (
        <Form.Item
          key={field}
          label={label}
          description={
            field === "pi" && piHint ? (
              <div className="quantity-mobile-pi-hint">
                {editor.piHistory.data?.item?.month} 按「{previousPi}」结算，和 IACUC 登记的「
                {formatPersonNames(iacucMatch?.pi)}」不一致，请核对。
                <Button block fill="outline" color="primary" onClick={() => setField("pi", previousPi)}>
                  带入「{previousPi}」
                </Button>
              </div>
            ) : undefined
          }
        >
          <ProjectValue editor={editor} field={field} label={label} matched={matched} />
        </Form.Item>
      ))}
    </Form>
  );
}

function ProjectValue({
  editor,
  field,
  label,
  matched,
}: {
  editor: QuantitySheetEditor;
  field: (typeof projectFields)[number][0];
  label: string;
  matched: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const ref = useRef<InputRef>(null);
  const value = editor.draft[field];
  const names = field === "pi" || field === "owner";
  const source = matched ? editor.iacucMatch?.[field] : undefined;
  const state = quantityAutoFillState(value, source, matched, names);
  const id = "quantity-mobile-" + field;
  return (
    <div className="quantity-mobile-source">
      <ResponsiveInput
        id={id}
        ref={ref}
        aria-label={label}
        aria-describedby={state.label ? id + "-status" : undefined}
        value={names && !focused ? formatPersonNames(value) : value}
        placeholder={state.label ? undefined : "待匹配"}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => editor.setField(field, event.target.value)}
      />
      {state.label ? (
        <span id={id + "-status"}>
          <Tag fill="outline" color={state.canRestore ? "warning" : "default"}>
            {state.label}
          </Tag>
        </span>
      ) : null}
      {state.canRestore ? (
        <Button
          aria-label={"恢复" + label + "来源值"}
          fill="none"
          color="primary"
          onClick={() => {
            editor.restoreSourceField(field);
            ref.current?.focus();
          }}
        >
          恢复来源值
        </Button>
      ) : null}
    </div>
  );
}
