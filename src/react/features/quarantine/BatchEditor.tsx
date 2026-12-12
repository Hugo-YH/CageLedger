import { useListPageSize } from "../../hooks/useListPageSize";
import { DateInput } from "../../components/ui/DateInput";
import { QuarantineTable as Table } from "./QuarantineLayout";
import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { FormFieldLabel, HelpPopover, ListRefreshStatus } from "../../components/ui";
import { useRef, useState, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, AutoComplete, Card, Collapse, Form, Space, Tag, Typography } from "antd";
import { Modal } from "../../components/ui/Modal";
import dayjs from "dayjs";
import { speciesLabel } from "../../../domain/intake";
import type { QuarantineBatch, QuarantineSource } from "../../../contracts/quarantine";
import { useQuarantineSources, useQuarantineWrite, useQuarantineQuery } from "../../api/quarantine";
import { id, intakeSource, quarantineReceiptDate, sourceLabel } from "./shared";

export function BatchEditor({
  initial,
  initialSources = [],
  onClose,
  onSaved,
  readFeedback,
}: {
  initial?: QuarantineBatch;
  initialSources?: QuarantineSource[];
  onClose: () => void;
  onSaved: (id: string) => void;
  readFeedback?: { accessDenied: boolean; content: ReactNode };
}) {
  const feedback = useOperationFeedback();
  const [draft, setDraft] = useState<QuarantineBatch>(() =>
    initial
      ? { ...initial, batchNo: initial.batchNo ?? initial.name, notes: initial.notes ?? "" }
      : {
          id: id(),
          batchNo: "",
          name: "",
          sources: initialSources,
          notes: "",
          conclusion: "",
          handling: "",
          updatedAt: "",
        },
  );
  const [dirty, setDirty] = useState(initialSources.length > 0);
  const [numberTouched, setNumberTouched] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize] = useListPageSize();
  const sources = useQuarantineSources("", "", page, pageSize, true);
  const datedSources = draft.sources.filter((source) => source.intakeDate);
  const actualSources = datedSources.filter((source) => source.receiptDateSource === "actual");
  const businessDate =
    (actualSources.length ? actualSources : datedSources).map((source) => source.intakeDate).sort()[0] ??
    dayjs().format("YYYY-MM-DD");
  const nextNumber = useQuarantineQuery<{ batchNo: string }>(
    `batch-number?businessDate=${encodeURIComponent(businessDate)}`,
    !initial,
  );
  const batchNo = initial || numberTouched ? draft.batchNo : nextNumber.data?.batchNo;
  const suppliers = useQuarantineQuery<{ items: string[] }>("supplier-options");
  const write = useQuarantineWrite();
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState({
    supplier: "",
    species: "小鼠",
    pi: "",
    owner: "",
    notes: "哨兵鼠",
    intakeDate: "",
  });
  const seenIntakes = new Set<string>();
  const sourceRows = [
    ...(initial?.sources ?? [])
      .filter((source) => !source.manual && source.intakeId)
      .map((source) => ({ ...source, id: source.intakeId })),
    ...(sources.data?.items ?? []).map((source) => ({
      ...source,
      intakeDate: source.receiptDate ?? source.intakeDate,
    })),
  ].filter((source) => {
    if (!source.id || seenIntakes.has(source.id)) return false;
    seenIntakes.add(source.id);
    return true;
  });
  const confirmLeave = useUnsavedChanges(dirty, write.isPending);
  function updateDraft(value: QuarantineBatch) {
    setDraft(value);
    setDirty(true);
  }
  function updateManual(value: typeof manual) {
    setManual(value);
    setDirty(true);
  }
  const [manualErrors, setManualErrors] = useState(false);
  function addManual() {
    if (!manual.supplier.trim() || !manual.species.trim()) {
      setManualErrors(true);
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLElement>('.quarantine-batch-form [aria-invalid="true"]');
        field?.scrollIntoView({ block: "center" });
        field?.focus();
      });
      return;
    }
    setManualErrors(false);
    updateDraft({
      ...draft,
      sources: [...draft.sources, { ...manual, id: id(), intakeId: "", iacuc: "", batchNo: "", manual: true }],
    });
    setError("");
  }
  async function save() {
    if (saving.current || readFeedback) return;
    if (!batchNo) {
      setError("请填写检疫批次编号");
      return;
    }
    saving.current = true;
    setError("");
    try {
      await write.mutateAsync({
        path: initial ? `batches/${initial.id}` : "batches",
        method: initial ? "PUT" : "POST",
        body: { item: { ...draft, batchNo, name: batchNo }, expectedUpdatedAt: initial?.updatedAt },
      });
      feedback.success("检疫批次已保存", batchNo);
      onSaved(draft.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      saving.current = false;
    }
  }
  function close() {
    if (!saving.current)
      void confirmLeave().then((leave) => {
        if (leave) onClose();
      });
  }
  if (readFeedback?.accessDenied)
    return (
      <Modal open title="编辑检疫批次" onCancel={close} footer={null} closable={!write.isPending}>
        {readFeedback.content}
      </Modal>
    );
  return (
    <Modal
      open
      title={initial ? "编辑检疫批次" : "新建检疫批次"}
      width={980}
      onCancel={close}
      onOk={() => void save()}
      confirmLoading={write.isPending}
      closable={!write.isPending}
      cancelButtonProps={{ disabled: write.isPending }}
      okButtonProps={{ "aria-label": "保存检疫批次", disabled: Boolean(readFeedback) }}
      okText="保存检疫批次"
      className="quarantine-modal"
    >
      {readFeedback?.content}
      <div data-feature="quarantine">
        {error && <Alert type="error" title={error} showIcon />}
        <Form className="quarantine-batch-form" layout="vertical" disabled={write.isPending}>
          <Card size="small" title="批次登记" extra={<Tag>{draft.sources.length} 项已选来源</Tag>}>
            <Form.Item
              label={
                <FormFieldLabel
                  label="检疫批次编号"
                  help={
                    initial
                      ? "首次保存后，批次编号固定。"
                      : `默认按${actualSources.length ? "最早实收日期" : "参考日期"} ${businessDate} 生成。首次保存前可以修改。`
                  }
                />
              }
              required
            >
              <Input
                aria-label="检疫批次编号"
                value={batchNo ?? ""}
                disabled={Boolean(initial)}
                placeholder="例如：B26090901"
                maxLength={initial ? undefined : 9}
                onChange={(e) => {
                  const batchNo = e.target.value.toUpperCase();
                  setNumberTouched(true);
                  updateDraft({ ...draft, batchNo, name: batchNo });
                }}
              />
            </Form.Item>
          </Card>
          <Card
            size="small"
            title={
              <Space size={4}>
                <span>选择覆盖来源</span>
                <HelpPopover label="选择覆盖来源说明">
                  将本次检疫覆盖的到货记录加入批次。实际抽样在检测记录中登记。
                </HelpPopover>
              </Space>
            }
          >
            {sources.error && (
              <Alert
                type="error"
                title={sources.error.message}
                action={
                  <Button icon={<ActionIcon name="refresh" />} onClick={() => void sources.refetch()}>
                    重试
                  </Button>
                }
              />
            )}
            <ListRefreshStatus active={sources.isFetching && !sources.isPending} />
            <Table
              mobileSummary={["supplier", "date", "pi", "species", "quantity"]}
              size="small"
              rowKey="id"
              dataSource={sourceRows}
              loading={sources.isLoading}
              scroll={{ x: 650 }}
              pagination={{
                current: page,
                pageSize: sources.data?.page.limit || pageSize,
                total: sources.data?.page.total,
                onChange: setPage,
                showSizeChanger: false,
              }}
              columns={[
                {
                  title: "到货日期",
                  key: "date",
                  render: (_, source) => quarantineReceiptDate(source.intakeDate, source.receiptDateSource),
                },
                { title: "供应商", dataIndex: "supplier" },
                { title: "课题组", dataIndex: "pi", render: (value: string) => formatPersonNames(value) },
                { title: "种类", key: "species", render: (_, row) => speciesLabel(row.species) || "—" },
                { title: "品系", render: (_, row) => row.strainStandard || row.strainRaw || "—" },
                { title: "数量", dataIndex: "quantity" },
                { title: "IACUC", dataIndex: "iacuc" },
                {
                  title: "覆盖",
                  key: "actions",
                  render: (_, row) => {
                    const selected = draft.sources.some((source) => source.intakeId === row.id);
                    return selected ? (
                      <Space size={4}>
                        <Tag color="blue">已添加</Tag>
                        <Button
                          type="link"
                          danger
                          onClick={() =>
                            updateDraft({
                              ...draft,
                              sources: draft.sources.filter((source) => source.intakeId !== row.id),
                            })
                          }
                        >
                          移除
                        </Button>
                      </Space>
                    ) : (
                      <Button
                        onClick={() => {
                          const existing = initial?.sources.find((source) => source.intakeId === row.id);
                          updateDraft({
                            ...draft,
                            sources: [...draft.sources, existing ?? intakeSource(row)],
                          });
                        }}
                      >
                        添加
                      </Button>
                    );
                  },
                },
              ]}
            />
            <Collapse
              size="small"
              items={[
                {
                  key: "manual-source",
                  label: "手工补充来源（哨兵鼠等）",
                  children: (
                    <>
                      <div className="quarantine-fields">
                        <Form.Item
                          label="供应商"
                          required
                          validateStatus={manualErrors && !manual.supplier.trim() ? "error" : undefined}
                          help={
                            manualErrors && !manual.supplier.trim() ? (
                              <span id="manual-supplier-error">请填写手工来源供应商</span>
                            ) : undefined
                          }
                        >
                          <AutoComplete
                            aria-label="手工供应商"
                            aria-invalid={manualErrors && !manual.supplier.trim()}
                            aria-describedby={
                              manualErrors && !manual.supplier.trim() ? "manual-supplier-error" : undefined
                            }
                            value={manual.supplier}
                            options={[
                              ...new Set([...(suppliers.data?.items ?? []), ...draft.sources.map((s) => s.supplier)]),
                            ].map((value) => ({ value }))}
                            onChange={(supplier) => updateManual({ ...manual, supplier })}
                          />
                        </Form.Item>
                        {(
                          [
                            ["species", "动物种类"],
                            ["pi", "课题组"],
                            ["owner", "联系人"],
                            ["notes", "来源说明"],
                          ] as const
                        ).map(([key, label]) => (
                          <Form.Item
                            label={label}
                            key={key}
                            required={key === "species"}
                            validateStatus={
                              key === "species" && manualErrors && !manual.species.trim() ? "error" : undefined
                            }
                            help={
                              key === "species" && manualErrors && !manual.species.trim() ? (
                                <span id="manual-species-error">请填写动物种类</span>
                              ) : undefined
                            }
                          >
                            <Input
                              aria-label={`手工${label}`}
                              aria-invalid={key === "species" && manualErrors && !manual.species.trim()}
                              aria-describedby={
                                key === "species" && manualErrors && !manual.species.trim()
                                  ? "manual-species-error"
                                  : undefined
                              }
                              value={manual[key]}
                              onChange={(e) => updateManual({ ...manual, [key]: e.target.value })}
                            />
                          </Form.Item>
                        ))}
                        <Form.Item label="来源日期">
                          <DateInput
                            label="手工来源日期"
                            value={manual.intakeDate ?? ""}
                            onChange={(date) => updateManual({ ...manual, intakeDate: date })}
                          />
                        </Form.Item>
                      </div>
                      <Button icon={<ActionIcon name="create" />} onClick={addManual}>
                        添加手工来源
                      </Button>
                      {draft.sources.some((source) => source.manual) && (
                        <>
                          <Typography.Title level={5}>已添加手工来源</Typography.Title>
                          <Space wrap>
                            {draft.sources
                              .filter((source) => source.manual)
                              .map((source) => (
                                <Tag
                                  key={source.id}
                                  closable={!write.isPending}
                                  onClose={() =>
                                    updateDraft({
                                      ...draft,
                                      sources: draft.sources.filter((value) => value.id !== source.id),
                                    })
                                  }
                                >
                                  {sourceLabel(source)}
                                </Tag>
                              ))}
                          </Space>
                        </>
                      )}
                    </>
                  ),
                },
              ]}
            />
          </Card>
          <Card size="small" title="批次备注">
            <Form.Item label="备注">
              <Input.TextArea
                aria-label="检疫批次备注"
                value={draft.notes}
                placeholder="可填写本批次需要说明的信息"
                onChange={(e) => updateDraft({ ...draft, notes: e.target.value })}
              />
            </Form.Item>
          </Card>
        </Form>
      </div>
    </Modal>
  );
}
