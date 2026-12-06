import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../domain/personNames";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, Button, Descriptions, Form, InputNumber, Typography } from "antd";

import type { IacucIndexItem } from "../../../contracts/administration";
import type { TechnicalServiceSheet } from "../../../contracts/technicalServices";
import { technicalServiceAmount } from "../../../domain/technicalServiceMoney";
import { createClientId } from "../../../domain/id";
import { useServiceCatalog, useServiceMutation } from "../../api/technicalServices";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import {
  ActionIcon,
  CommandBar,
  DataTable,
  DateInput,
  ReadOnlyInput,
  type LowFrequencyAction,
} from "../../components/ui";
import { useQuantityIacuc } from "../billing/hooks/useQuantityIacuc";
import { ServiceTotals } from "./ServiceTotals";
import { serviceRowErrors } from "./serviceValidation";
import dayjs from "dayjs";

function newServiceSheet(): TechnicalServiceSheet {
  const month = new Date().toISOString().slice(0, 7);
  return {
    id: createClientId(),
    month,
    iacuc: "",
    facility: "zhujiang",
    customerType: "internal",
    serviceId: "",
    serviceName: "",
    unit: "",
    unitPrice: 0,
    pi: "",
    project: "",
    owner: "",
    funding: "",
    manager: "",
    notes: "",
    updatedAt: "",
    rows: [{ id: createClientId(), date: `${month}-01`, quantity: 0 }],
    totalAmount: 0,
    totalQuantity: 0,
    serviceDayCount: 0,
  };
}

export function ServiceEditor({
  initial,
  onSaved,
  onCancel,
  toolbarActions,
}: {
  toolbarActions?: LowFrequencyAction[];
  initial?: TechnicalServiceSheet;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const feedback = useOperationFeedback();
  const [draft, setDraft] = useState(() =>
    initial
      ? { ...structuredClone(initial), rows: initial.rows.map((row) => ({ ...row, id: createClientId() })) }
      : newServiceSheet(),
  );
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [addedRowIds, setAddedRowIds] = useState<Set<string>>(() => new Set());
  const editorRef = useRef<HTMLDivElement>(null);
  const addRowButtonRef = useRef<HTMLButtonElement>(null);
  const pendingRowFocus = useRef<number | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  useEffect(() => {
    if (reducedMotion) setAddedRowIds(new Set());
  }, [reducedMotion]);
  const catalog = useServiceCatalog();
  const mutation = useServiceMutation();
  const editorDisabled = Boolean(initial?.protected) || mutation.isPending;
  const saving = useRef(false);
  const [baseline, setBaseline] = useState(() => JSON.stringify(draft));
  useUnsavedChanges(JSON.stringify(draft) !== baseline, mutation.isPending);
  const applyIacuc = useCallback(
    (item: IacucIndexItem) =>
      setDraft((previous) => ({
        ...previous,
        iacuc: item.iacuc,
        project: (initial?.iacuc === item.iacuc ? initial.project : item.project) || "",
        pi: (initial?.iacuc === item.iacuc ? initial.pi : item.pi) || "",
        owner: (initial?.iacuc === item.iacuc ? initial.owner : item.owner) || "",
        funding: (initial?.iacuc === item.iacuc ? initial.funding : item.funding) || "",
      })),
    [initial],
  );
  const iacuc = useQuantityIacuc(draft.iacuc, applyIacuc);
  const selected =
    draft.priceSnapshot && draft.priceSnapshot.id === draft.serviceId
      ? draft.priceSnapshot
      : catalog.data?.items.find((item) => item.id === draft.serviceId);
  const price = selected ? (draft.customerType === "external" ? selected.externalPrice : selected.internalPrice) : 0;
  const rowErrors = serviceRowErrors(draft, selected?.unit || "");
  const saveHint = initial?.protected
    ? "该明细已进入结算流程，当前不可编辑。"
    : !draft.pi
      ? "请先填写并匹配有效的 IACUC，带入项目负责人。"
      : !selected
        ? "请选择技术服务项目；读取失败时可重试加载收费标准。"
        : "";
  const quantity = draft.rows.reduce((sum, row) => sum + row.quantity, 0);
  const amount =
    draft.rows.reduce((sum, row) => sum + Math.round(technicalServiceAmount(row.quantity, price) * 100), 0) / 100;
  const days = new Set(draft.rows.filter((row) => row.quantity > 0).map((row) => row.date)).size;

  useLayoutEffect(() => {
    const rowIndex = pendingRowFocus.current;
    if (rowIndex === null) return;
    pendingRowFocus.current = null;
    const dateInput = editorRef.current?.querySelector<HTMLElement>(`[aria-label="服务日期 ${rowIndex + 1}"]`);
    (dateInput || addRowButtonRef.current)?.focus();
  }, [draft.rows.length]);

  function updateRow(index: number, patch: Partial<TechnicalServiceSheet["rows"][number]>) {
    setDraft((previous) => ({
      ...previous,
      rows: previous.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    }));
  }

  function addRow() {
    const id = createClientId();
    pendingRowFocus.current = draft.rows.length;
    if (!reducedMotion) setAddedRowIds((current) => new Set(current).add(id));
    const available = Array.from(
      { length: dayjs(`${draft.month}-01`).daysInMonth() },
      (_, index) => `${draft.month}-${String(index + 1).padStart(2, "0")}`,
    ).find((date) => !draft.rows.some((row) => row.date === date));
    setDraft((previous) => ({
      ...previous,
      rows: [...previous.rows, { id, date: available || "", quantity: 0 }],
    }));
  }

  function removeRow(index: number) {
    clearAddedRow(draft.rows[index]?.id);
    pendingRowFocus.current = Math.min(index, draft.rows.length - 2);
    setDraft((previous) => ({ ...previous, rows: previous.rows.filter((__, currentIndex) => currentIndex !== index) }));
  }

  function clearAddedRow(id?: string) {
    if (!id) return;
    setAddedRowIds((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }

  async function save() {
    if (saving.current || mutation.isPending || initial?.protected || !draft.pi || !selected) return;
    if (rowErrors.some((error) => error.date || error.quantity)) {
      setNotice({ error: true, text: "请核对标红的服务日期与计费数量。" });
      editorRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving.current = true;
    setNotice(null);
    try {
      await mutation.mutateAsync({ kind: "save", sheet: draft, editing: Boolean(initial) });
      setBaseline(JSON.stringify(draft));
      feedback.success("技术服务明细已保存", `${draft.month} · ${draft.iacuc}`);
      if (onSaved) onSaved();
      else {
        setNotice(null);
        iacuc.reset();
        setAddedRowIds(new Set());
        const fresh = newServiceSheet();
        setBaseline(JSON.stringify(fresh));
        setDraft(fresh);
      }
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : "保存失败，请重试" });
    } finally {
      saving.current = false;
    }
  }

  return (
    <div ref={editorRef} className="technical-service-editor-shell">
      <Form
        className="technical-service-editor"
        disabled={editorDisabled}
        layout="vertical"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
        }}
        onFinish={() => void save()}
        aria-label="技术服务明细录入"
      >
        <CommandBar
          title={initial ? "编辑技术服务明细" : "录入技术服务明细"}
          titleSize={initial ? "section" : "page"}
          description="匹配 IACUC 后选择服务项目，收费标准自动带入。按实际服务日期填写计费数量。"
          ariaLabel="技术服务明细录入操作"
          sticky={!initial}
          actions={
            onCancel ? (
              <Button icon={<ActionIcon name="back" />} disabled={false} onClick={onCancel}>
                取消
              </Button>
            ) : null
          }
          responsiveActions={
            editorDisabled ? toolbarActions?.map((action) => ({ ...action, disabled: true })) : toolbarActions
          }
          primaryAction={
            <Button
              icon={<ActionIcon name="save" />}
              type="primary"
              htmlType="submit"
              loading={mutation.isPending}
              disabled={mutation.isPending || !draft.pi || !selected || initial?.protected}
            >
              保存技术服务明细
            </Button>
          }
        />
        <div className={initial ? "technical-service-form-panel" : "panel large technical-service-form-panel"}>
          {saveHint ? <Typography.Paragraph type="secondary">{saveHint}</Typography.Paragraph> : null}
          {notice ? (
            <Alert
              role={notice.error ? "alert" : "status"}
              showIcon
              type={notice.error ? "error" : "success"}
              title={notice.text}
            />
          ) : null}
          {catalog.isError ? (
            <Alert
              showIcon
              type="error"
              title="收费标准读取失败"
              action={<Button onClick={() => void catalog.refetch()}>重试</Button>}
            />
          ) : null}
          <section className="technical-service-field-cluster" aria-label="项目与收费标准">
            <Typography.Title level={3} className="technical-service-section-title">
              项目与收费标准
            </Typography.Title>
            <div className="technical-service-fields">
              <Form.Item label="月份" htmlFor="service-month" required>
                <DateInput
                  id="service-month"
                  label="月份"
                  picker="month"
                  value={draft.month}
                  onChange={(month) => setDraft((previous) => ({ ...previous, month }))}
                />
              </Form.Item>
              <Form.Item label="IACUC 编号" htmlFor="service-iacuc" required>
                <Input
                  id="service-iacuc"
                  list="service-iacuc-options"
                  value={draft.iacuc}
                  onChange={(event) =>
                    setDraft((previous) => ({
                      ...previous,
                      iacuc: event.target.value,
                      pi: "",
                      project: "",
                      funding: "",
                      owner: "",
                    }))
                  }
                  onBlur={() => void iacuc.apply(draft.iacuc)}
                />
                <datalist id="service-iacuc-options">
                  {iacuc.options.map((item) => (
                    <option key={item.iacuc} value={item.iacuc}>
                      {item.project}
                    </option>
                  ))}
                </datalist>
              </Form.Item>
              <Form.Item label="服务设施" htmlFor="service-facility" required>
                <Select
                  id="service-facility"
                  value={draft.facility}
                  onChange={(facility) => setDraft((previous) => ({ ...previous, facility }))}
                  options={[
                    { value: "zhujiang", label: "珠江新城" },
                    { value: "bioisland", label: "生物岛" },
                  ]}
                />
              </Form.Item>
              <Form.Item label="计费类别" htmlFor="service-customer" required>
                <Select
                  id="service-customer"
                  value={draft.customerType}
                  onChange={(customerType) =>
                    setDraft((previous) => ({ ...previous, customerType, priceSnapshot: undefined }))
                  }
                  options={[
                    { value: "internal", label: "院内" },
                    { value: "external", label: "院外" },
                  ]}
                />
              </Form.Item>
              <Form.Item className="technical-service-wide-field" label="技术服务项目" htmlFor="service-item" required>
                <Select
                  id="service-item"
                  showSearch={{ optionFilterProp: "label" }}
                  loading={catalog.isPending}
                  value={draft.serviceId || undefined}
                  onChange={(serviceId) =>
                    setDraft((previous) => ({ ...previous, serviceId, priceSnapshot: undefined }))
                  }
                  options={(catalog.data?.items || []).map((item) => ({ value: item.id, label: item.name }))}
                />
              </Form.Item>
              <Form.Item className="technical-service-wide-field" label="收费标准" htmlFor="service-unit-price">
                <ReadOnlyInput
                  id="service-unit-price"
                  value={selected ? `${price.toFixed(2)} 元／${selected.unit}` : ""}
                  placeholder="选择服务项目后自动匹配"
                  title="根据服务项目和计费类别自动匹配，无需编辑；可选中复制"
                />
              </Form.Item>
            </div>
            <section className="technical-service-project-info" aria-label="IACUC项目信息">
              <Descriptions
                size="small"
                column={{ xs: 1, md: 2 }}
                items={[
                  {
                    key: "project",
                    label: "科研项目",
                    span: "filled",
                    children: (
                      <Typography.Paragraph
                        className="technical-service-project-text"
                        ellipsis={{
                          rows: 2,
                          expandable: "collapsible",
                          symbol: (expanded) => (expanded ? "收起" : "展开"),
                        }}
                        copyable={draft.project ? { text: draft.project, tooltips: ["复制项目名称", "已复制"] } : false}
                      >
                        {draft.project || "待匹配IACUC"}
                      </Typography.Paragraph>
                    ),
                  },
                  { key: "pi", label: "项目负责人", children: formatPersonNames(draft.pi) || "待匹配" },
                  {
                    key: "funding",
                    label: "项目来源",
                    children: (
                      <Typography.Text
                        copyable={draft.funding ? { text: draft.funding, tooltips: ["复制项目来源", "已复制"] } : false}
                      >
                        {draft.funding || "—"}
                      </Typography.Text>
                    ),
                  },
                  { key: "source", label: "收费依据", span: "filled", children: selected?.source || "—" },
                ]}
              />
            </section>
            {iacuc.error ? <Alert showIcon type="error" title={iacuc.error} /> : null}
            {selected?.notes ? <Alert showIcon type="info" title={selected.notes} /> : null}
          </section>
          <section className="technical-service-field-cluster" aria-label="日期与计费数量">
            <CommandBar
              title="日期与计费数量"
              titleSize="section"
              description="日期可从日历选择；手动输入后按 Enter 确认。"
              ariaLabel="技术服务日期操作"
              actions={
                <Button
                  ref={addRowButtonRef}
                  icon={<ActionIcon name="create" />}
                  disabled={Boolean(initial?.protected) || mutation.isPending || draft.rows.length >= 31}
                  onClick={addRow}
                >
                  添加服务日期
                </Button>
              }
            />
            <ServiceTotals days={days} quantity={quantity} unit={selected?.unit || ""} amount={amount} />
            <DataTable
              className="technical-service-date-table"
              resizeKey="technical-service-entry"
              pagination={false}
              rowKey="id"
              dataSource={draft.rows}
              scroll={{ x: 620 }}
              onRow={(row) =>
                addedRowIds.has(row.id || "")
                  ? {
                      className: "technical-service-row-added",
                      onAnimationEnd: (event) => {
                        if (event.animationName === "technical-service-row-added") clearAddedRow(row.id);
                      },
                    }
                  : {}
              }
              columns={[
                {
                  title: "日期",
                  key: "date",
                  className: "technical-service-date-cell",
                  width: 240,
                  render: (_, row, index) => (
                    <div className="technical-service-row-field">
                      <span className="technical-service-row-field-label">日期</span>
                      <DateInput
                        label={`服务日期 ${index + 1}`}
                        value={row.date}
                        required
                        min={`${draft.month}-01`}
                        max={dayjs(`${draft.month}-01`).endOf("month").format("YYYY-MM-DD")}
                        status={rowErrors[index]?.date ? "error" : undefined}
                        aria-invalid={Boolean(rowErrors[index]?.date)}
                        aria-describedby={rowErrors[index]?.date ? `service-date-${index}-error` : undefined}
                        onChange={(date) => updateRow(index, { date })}
                      />
                      {rowErrors[index]?.date ? (
                        <Typography.Text id={`service-date-${index}-error`} type="danger">
                          {rowErrors[index].date}
                        </Typography.Text>
                      ) : null}
                    </div>
                  ),
                },
                {
                  title: `计费数量${selected ? `（${selected.unit}）` : ""}`,
                  key: "quantity",
                  className: "technical-service-quantity-cell",
                  width: 180,
                  render: (_, row, index) => (
                    <div className="technical-service-row-field">
                      <span className="technical-service-row-field-label">
                        数量{selected ? `（${selected.unit}）` : ""}
                      </span>
                      <InputNumber
                        aria-label={`计费数量 ${index + 1}`}
                        min={0}
                        max={1_000_000}
                        status={rowErrors[index]?.quantity ? "error" : undefined}
                        aria-invalid={Boolean(rowErrors[index]?.quantity)}
                        aria-describedby={rowErrors[index]?.quantity ? `service-quantity-${index}-error` : undefined}
                        step={selected?.unit === "小时" ? 0.5 : 1}
                        value={row.quantity}
                        onChange={(value) => updateRow(index, { quantity: Number(value ?? 0) })}
                      />
                      {rowErrors[index]?.quantity ? (
                        <Typography.Text id={`service-quantity-${index}-error`} type="danger">
                          {rowErrors[index].quantity}
                        </Typography.Text>
                      ) : null}
                    </div>
                  ),
                },
                {
                  title: "当日金额（元）",
                  key: "amount",
                  className: "technical-service-amount-cell",
                  width: 180,
                  align: "right",
                  render: (_, row) => (
                    <span className="technical-service-row-amount">
                      <span>当日金额</span>
                      <strong>{technicalServiceAmount(row.quantity, price).toFixed(2)}</strong>
                      <span>元</span>
                    </span>
                  ),
                },
                {
                  title: "操作",
                  key: "action",
                  className: "technical-service-date-action",
                  width: 160,
                  fixed: "right",
                  render: (_, __, index) => (
                    <Button
                      danger
                      disabled={mutation.isPending || draft.rows.length === 1}
                      onClick={() => removeRow(index)}
                    >
                      移除第{index + 1}行
                    </Button>
                  ),
                },
              ]}
            />
            <Form.Item label="备注" htmlFor="service-notes">
              <Input.TextArea
                id="service-notes"
                value={draft.notes}
                onChange={(event) => setDraft((previous) => ({ ...previous, notes: event.target.value }))}
              />
            </Form.Item>
          </section>
        </div>
      </Form>
    </div>
  );
}
