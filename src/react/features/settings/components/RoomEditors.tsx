import { Form as MobileForm } from "antd-mobile";
import { ResponsiveSelect } from "../../../components/ui/ResponsiveSelect";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { ConfigProvider } from "antd";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { useId, useState } from "react";
import { useUnsavedChanges } from "../../../hooks/useUnsavedChanges";
import type { CageRack, CageRoom, CageSlot } from "../../../api/contracts";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Form } from "antd";
import { ModalShell } from "../../../components/WorkspaceUi";
import {
  checkManualSlotCodes,
  generateAxisSlotCodes,
  generateSlots,
  validRackSize,
  type RackAxisNumberingDraft,
  type RackNumberingDraft,
  type RoomDraft,
} from "../model";
import { useAsyncFormAction } from "../../../hooks/useAsyncFormAction";
import { ManualSlotFields } from "./ManualSlotFields";
import { RackAxisFields } from "./RackAxisFields";

const facilityOptions = [
  ["zhujiang", "珠江新城设施"],
  ["bioisland", "生物岛设施"],
];
const speciesOptions = [
  ["mouse", "小鼠"],
  ["rat", "大鼠"],
  ["guinea_pig", "豚鼠"],
  ["rabbit", "兔"],
  ["monkey", "猴"],
  ["dog", "犬"],
  ["pig", "猪"],
];
const billingOptions = [
  ["mouse_standard", "小鼠饲养费"],
  ["mouse_diabetic", "糖尿病小鼠饲养费"],
  ["rat_standard", "大鼠饲养费"],
  ["rat_diabetic", "糖尿病大鼠饲养费"],
  ["guinea_pig", "豚鼠饲养费"],
  ["rabbit", "兔饲养费"],
  ["monkey", "猴饲养费"],
  ["pig", "猪饲养费"],
  ["dog", "犬饲养费"],
];

export function RoomEditor({
  draft,
  pending,
  onChange,
  onClose,
  onSave,
}: {
  draft: RoomDraft;
  pending: boolean;
  onChange: (draft: RoomDraft) => void;
  onClose: () => void;
  onSave: () => Promise<unknown>;
}) {
  const action = useAsyncFormAction("饲养间保存失败，请重试");
  const [initial] = useState(() => JSON.stringify(draft));
  const busy = pending || action.pending;
  const confirmLeave = useUnsavedChanges(JSON.stringify(draft) !== initial, busy);
  const close = () => {
    if (pending || action.isPending()) return;
    void confirmLeave().then((leave) => {
      if (leave && !action.isPending()) onClose();
    });
  };
  const update = (key: keyof RoomDraft, value: string | number) => onChange({ ...draft, [key]: value });
  return (
    <ModalShell
      ariaLabel={draft.name ? "编辑饲养间" : "新增饲养间"}
      className="settings-editor-modal settings-room-editor"
      busy={busy}
      onClose={close}
    >
      <div className="modal-shell-head">
        <h2>{draft.name ? "编辑饲养间" : "新增饲养间"}</h2>
        <Button aria-label="关闭" size="small" disabled={busy} onClick={close}>
          关闭
        </Button>
      </div>
      <RoomForm disabled={busy}>
        {action.error ? <Alert role="alert" showIcon title={action.error} type="error" /> : null}
        <Field label="饲养间名称" value={draft.name} onChange={(value) => update("name", value)} />
        <Field label="区域" value={draft.area || ""} onChange={(value) => update("area", value)} />
        <Field label="房间管理员" value={draft.roomManager || ""} onChange={(value) => update("roomManager", value)} />
        <div className="compact-form-row half">
          <Select
            label="所属设施"
            value={draft.facility || "zhujiang"}
            options={facilityOptions}
            onChange={(value) => update("facility", value)}
          />
          <Select
            label="默认动物"
            value={draft.defaultSpecies || "mouse"}
            options={speciesOptions}
            onChange={(value) => update("defaultSpecies", value)}
          />
        </div>
        <Select
          label="默认收费项目"
          value={draft.defaultBillingItem || "mouse_standard"}
          options={billingOptions}
          onChange={(value) => update("defaultBillingItem", value)}
        />
        <div className="compact-form-row half">
          <Select
            label="默认院内/院外"
            value={draft.defaultCustomerType || "internal"}
            options={[
              ["internal", "院内"],
              ["external", "院外"],
            ]}
            onChange={(value) => update("defaultCustomerType", value)}
          />
          <Field
            label="默认每笼只数"
            type="number"
            value={String(draft.defaultAnimalCount || 1)}
            onChange={(value) => update("defaultAnimalCount", Math.max(Number(value), 1))}
          />
        </div>
      </RoomForm>
      <div className="modal-shell-actions">
        <Button disabled={busy} onClick={close}>
          取消
        </Button>
        <Button
          disabled={busy || !draft.name.trim()}
          loading={busy}
          type="primary"
          onClick={() => void action.run(onSave, onClose)}
        >
          保存饲养间
        </Button>
      </div>
    </ModalShell>
  );
}
export function RackEditor({
  draft,
  existing,
  existingSlots = [],
  rooms,
  pending,
  onChange,
  onClose,
  onSave,
}: {
  draft: CageRack;
  existing: boolean;
  existingSlots?: CageSlot[];
  rooms: CageRoom[];
  pending: boolean;
  onChange: (draft: CageRack) => void;
  onClose: () => void;
  onSave: (numbering?: RackNumberingDraft) => Promise<unknown>;
}) {
  const action = useAsyncFormAction("笼架保存失败，请重试");
  const [initial] = useState(() => JSON.stringify(draft));
  const [numbering, setNumbering] = useState(draft.slotNumbering ?? (draft.slotNumberStart ? "sequence" : "grid"));
  const [slotNumberStart, setSlotNumberStart] = useState<number | null>(1);
  const [manualCodes, setManualCodes] = useState<Record<string, string>>({});
  const [axisDraft, setAxisDraft] = useState<RackAxisNumberingDraft>({ rowLabels: "", colLabels: "", order: "auto" });
  const startHelpId = useId();
  const sizeValid = validRackSize(draft);
  const sequential = !existing && numbering === "sequence";
  const axes = !existing && numbering === "axes";
  const axisResult = axes && sizeValid ? generateAxisSlotCodes(draft, axisDraft) : undefined;
  const manual = numbering === "manual";
  const manualSlots =
    manual && sizeValid ? generateSlots({ ...draft, slotNumbering: "manual" }, existingSlots, manualCodes) : [];
  const { missingCount, duplicates } = checkManualSlotCodes(manualSlots);
  const endNumber = slotNumberStart == null ? null : slotNumberStart + (draft.rows * draft.cols - 1);
  const startError = sequential
    ? slotNumberStart == null || !Number.isSafeInteger(slotNumberStart) || slotNumberStart < 1
      ? "请输入正整数作为起始序号"
      : sizeValid && !Number.isSafeInteger(endNumber)
        ? "编号范围超出有效整数范围"
        : ""
    : "";
  const title = existing ? "编辑笼架" : "新增笼架";
  const busy = pending || action.pending;
  const confirmLeave = useUnsavedChanges(
    JSON.stringify(draft) !== initial ||
      (!existing &&
        (numbering !== "grid" || Boolean(axisDraft.rowLabels || axisDraft.colLabels) || axisDraft.order !== "auto")) ||
      Object.keys(manualCodes).length > 0,
    busy,
  );
  const close = () => {
    if (pending || action.isPending()) return;
    void confirmLeave().then((leave) => {
      if (leave && !action.isPending()) onClose();
    });
  };
  const update = (key: keyof CageRack, value: string | number) => onChange({ ...draft, [key]: value });
  const rackName = (roomId: string, index: number) => {
    const room = rooms.find((item) => item.id === roomId);
    return room ? `${room.name} ${String(index).padStart(2, "0")} 号笼架` : draft.name;
  };
  const updateRoom = (roomId: string) => onChange({ ...draft, roomId, name: rackName(roomId, draft.index) });
  const updateIndex = (value: number) => {
    const index = Math.max(Number(value), 1);
    onChange({ ...draft, index, name: rackName(draft.roomId, index) });
  };
  return (
    <ModalShell ariaLabel={title} className="settings-editor-modal" busy={busy} onClose={close}>
      <div className="modal-shell-head">
        <h2>{title}</h2>
        <Button aria-label="关闭" size="small" disabled={busy} onClick={close}>
          关闭
        </Button>
      </div>
      <RoomForm disabled={busy}>
        {action.error ? <Alert role="alert" showIcon title={action.error} type="error" /> : null}
        <Form component={false} layout="vertical">
          <Form.Item label="所属饲养间">
            <ResponsiveSelect
              aria-label="所属饲养间"
              showSearch={{ optionFilterProp: "label" }}
              options={rooms.map((room) => ({ label: room.name, value: room.id }))}
              value={draft.roomId}
              onChange={(value) => updateRoom(value)}
            />
          </Form.Item>
        </Form>
        <div className="compact-form-row third">
          <Field
            label="笼架编号"
            type="number"
            value={String(draft.index)}
            onChange={(value) => updateIndex(Number(value))}
          />
          <Field
            label="行数"
            type="number"
            value={String(draft.rows)}
            onChange={(value) => update("rows", Math.max(Number(value), 1))}
          />
          <Field
            label="列数"
            type="number"
            value={String(draft.cols)}
            onChange={(value) => update("cols", Math.max(Number(value), 1))}
          />
        </div>
        {!existing ? (
          <>
            <Select
              label="笼位编号规则"
              value={numbering}
              options={[
                ["grid", "字母＋行号（A1、B1、C1）"],
                ["sequence", "连续数字（自然序号）"],
                ["axes", "按行列标签组合"],
                ["manual", "自由编号"],
              ]}
              onChange={setNumbering}
            />
            {axes ? <RackAxisFields draft={axisDraft} result={axisResult} onChange={setAxisDraft} /> : null}
            {sequential ? (
              <Form component={false} layout="vertical">
                <Form.Item
                  label="起始序号"
                  validateStatus={startError ? "error" : undefined}
                  help={
                    <span id={startHelpId}>
                      {startError ||
                        (sizeValid ? `从左到右逐行编号，范围 ${slotNumberStart}–${endNumber}` : "从左到右逐行编号")}
                    </span>
                  }
                >
                  <Input
                    aria-label="起始序号"
                    aria-describedby={startHelpId}
                    aria-invalid={Boolean(startError)}
                    type="number"
                    min={1}
                    step={1}
                    value={slotNumberStart ?? ""}
                    onChange={(event) => setSlotNumberStart(event.target.value ? Number(event.target.value) : null)}
                  />
                </Form.Item>
              </Form>
            ) : null}
          </>
        ) : null}
        {manual && sizeValid ? (
          <ManualSlotFields
            cols={draft.cols}
            slots={manualSlots}
            existingSlots={existingSlots}
            manualCodes={manualCodes}
            missingCount={missingCount}
            duplicates={duplicates}
            onChange={(key, value) => setManualCodes((codes) => ({ ...codes, [key]: value }))}
          />
        ) : null}
      </RoomForm>
      <div className="modal-shell-actions">
        <Button disabled={busy} onClick={close}>
          取消
        </Button>
        <Button
          disabled={
            busy ||
            !sizeValid ||
            (axes && !axisResult?.codes) ||
            Boolean(startError) ||
            missingCount > 0 ||
            duplicates.size > 0
          }
          loading={busy}
          type="primary"
          onClick={() =>
            void action.run(
              () =>
                onSave({
                  slotNumberStart: sequential ? (slotNumberStart ?? undefined) : undefined,
                  manualCodes: axes ? axisResult?.codes : manual ? manualCodes : undefined,
                }),
              onClose,
            )
          }
        >
          保存笼架
        </Button>
      </div>
    </ModalShell>
  );
}
function Field({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
}) {
  return (
    <RoomField label={label}>
      <Input
        aria-label={label}
        min={type === "number" ? 1 : undefined}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </RoomField>
  );
}
function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[][];
  onChange: (value: string) => void;
}) {
  return (
    <RoomField label={label}>
      <ResponsiveSelect
        aria-label={label}
        options={options.map(([key, text]) => ({ label: text, value: key }))}
        value={value}
        onChange={onChange}
      />
    </RoomField>
  );
}

function RoomForm({ disabled, children }: { disabled: boolean; children: React.ReactNode }) {
  const mobile = useIsMobileLayout();
  if (!mobile)
    return (
      <Form component="div" className="modal-shell-body form" disabled={disabled}>
        {children}
      </Form>
    );
  return (
    <ConfigProvider componentDisabled={disabled}>
      <MobileForm className="modal-shell-body mobile-settings-form" disabled={disabled} layout="vertical">
        {children}
      </MobileForm>
    </ConfigProvider>
  );
}
function RoomField({ label, children }: { label: string; children: React.ReactNode }) {
  const mobile = useIsMobileLayout();
  return mobile ? (
    <MobileForm.Item label={label}>{children}</MobileForm.Item>
  ) : (
    <Form component={false} layout="vertical">
      <Form.Item label={label}>{children}</Form.Item>
    </Form>
  );
}
