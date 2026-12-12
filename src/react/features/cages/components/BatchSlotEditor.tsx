import { useMemo, useState } from "react";
import { Alert, Progress, Typography } from "antd";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import type { CageRack, CageSlot, Occupancy } from "../../../api/contracts";
import { ModalShell } from "../../../components/WorkspaceUi";
import { ActionButton, FormFieldLabel } from "../../../components/ui";
import {
  cageCode,
  currentOccupancyIndex,
  defaultCageStrain,
  emptyOccupancy,
  identifiedCageSpecies,
  slotPosition,
} from "../../../../domain/cages";
import { animalSpeciesOptions, speciesLabel } from "../../../../domain/intake";
import { Field, SexSelect, SlotStatusSelect } from "./CageFormControls";
import { CageStrainInput } from "./CageStrainInput";
import { useUnsavedChanges } from "../../../hooks/useUnsavedChanges";
import { today } from "./cageWorkspaceDate";
import { useBatchSlotOperation, type BatchSlotWrite } from "./useBatchSlotOperation";

type BatchDraft = Pick<
  Occupancy,
  | "status"
  | "iacuc"
  | "project"
  | "pi"
  | "owner"
  | "startDate"
  | "endDate"
  | "notes"
  | "species"
  | "animalCount"
  | "animalSex"
  | "specification"
  | "birthDate"
  | "feedingDays"
>;

export function BatchSlotEditor({
  slots,
  rack,
  roomName,
  roomSpecies,
  occupancies,
  roomId,
  onClose,
  onDone,
  beginOperation,
}: {
  slots: CageSlot[];
  rack: CageRack;
  roomName: string;
  roomSpecies: string;
  occupancies: Occupancy[];
  roomId: string;
  onClose: () => void;
  onDone: (message: string) => void;
  beginOperation: () => () => boolean;
}) {
  const occupancyBySlot = useMemo(() => currentOccupancyIndex(occupancies), [occupancies]);
  const [draft, setDraft] = useState<BatchDraft>(() => {
    const first = slots.map((slot) => occupancyBySlot.get(slot.id)).find(Boolean);
    return {
      status: first?.status === "reserved" ? "reserved" : "active",
      iacuc: first?.iacuc || "",
      project: first?.project || "",
      pi: first?.pi || "",
      owner: first?.owner || "",
      startDate: first?.startDate || today,
      endDate: first?.endDate || "",
      notes: first?.notes || "",
    };
  });
  const [strainEdit, setStrainEdit] = useState<{ species: string; value: string | null }>();
  const targets = slots.map((slot) => {
    const current = occupancyBySlot.get(slot.id);
    const species = identifiedCageSpecies(current?.species, roomSpecies);
    const changesSpecies = Boolean(draft.species && species && draft.species !== species);
    return { slot, current, species, changesSpecies };
  });
  const firstSpecies = targets[0]?.species || "";
  const sharedSpecies = targets.every((target) => target.species === firstSpecies) ? firstSpecies : "";
  const species = draft.species || sharedSpecies;
  const defaultStrain = defaultCageStrain(species);
  const prefilledStrain = targets.every(({ current, changesSpecies }) => !current || changesSpecies)
    ? defaultStrain
    : undefined;
  const strainScopeChanged = strainEdit && strainEdit.species !== species;
  const animalScopeChanged = strainScopeChanged || (draft.birthDate && species !== "monkey");
  const [confirmClear, setConfirmClear] = useState(false);
  const operation = useBatchSlotOperation(roomId, beginOperation, onDone);
  const [original] = useState(() => JSON.stringify(draft));
  const confirmLeave = useUnsavedChanges(
    JSON.stringify(draft) !== original || Boolean(strainEdit || operation.job),
    operation.busy,
  );
  const close = () => {
    if (operation.isBusy()) return;
    void confirmLeave().then((leave) => {
      if (leave && !operation.isBusy()) onClose();
    });
  };
  const frozen = operation.busy || Boolean(operation.job);
  function update<Key extends keyof BatchDraft>(key: Key, value: BatchDraft[Key]) {
    setDraft((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }
  function changeSpecies(value: string) {
    const nextSpecies = value || sharedSpecies;
    setStrainEdit((current) => (current?.species === nextSpecies ? current : undefined));
    setDraft((current) => {
      const next = { ...current };
      if (value) next.species = value;
      else delete next.species;
      if (nextSpecies !== "monkey") delete next.birthDate;
      return next;
    });
  }
  function prepare(kind: "save" | "clear"): BatchSlotWrite[] {
    const { species: chosenSpecies, ...fields } = draft;
    return targets.map<BatchSlotWrite>(({ slot, current, species: originalSpecies, changesSpecies }) => {
      if (kind === "clear")
        return current ? { item: { ...current, status: "ended", endDate: today }, exists: true } : null;
      const savedSpecies =
        chosenSpecies || (!current || (strainEdit && !current.species?.trim()) ? originalSpecies : "");
      const strain = strainEdit
        ? strainEdit.value
        : !current || changesSpecies
          ? (defaultCageStrain(chosenSpecies || originalSpecies) ?? (changesSpecies ? null : undefined))
          : undefined;
      return {
        item: {
          ...(current || emptyOccupancy(slot.id, cageCode(slot, rack.index, roomName), today)),
          ...fields,
          ...(savedSpecies ? { species: savedSpecies } : {}),
          ...(strain === undefined ? {} : { strainStandard: strain }),
          slotId: slot.id,
        },
        exists: Boolean(current),
      };
    });
  }
  return (
    <ModalShell
      ariaLabel={`批量编辑 ${slots.length} 个笼位`}
      className="cage-slot-modal"
      width={720}
      busy={operation.busy}
      onClose={close}
    >
      <div className="modal-shell-head">
        <div>
          <h2 id="batch-slot-title">批量编辑 {slots.length} 个笼位</h2>
          <p>{slots.map(slotPosition).join("、")}</p>
        </div>
        <ActionButton aria-label="关闭" disabled={operation.busy} onClick={close}>
          关闭
        </ActionButton>
      </div>
      <div className="modal-shell-body form compact-slot-form">
        {operation.job ? (
          <div role="status" aria-live="polite">
            <Typography.Text>
              已处理 {operation.job.completed}/{operation.job.items.length} 个笼位
            </Typography.Text>
            <Progress
              aria-label="笼位批量处理进度"
              percent={
                operation.job.items.length
                  ? Math.round((operation.job.completed / operation.job.items.length) * 100)
                  : 0
              }
              status={operation.error ? "exception" : "active"}
            />
          </div>
        ) : null}
        {operation.error ? (
          <Alert
            showIcon
            type="error"
            title={operation.error}
            description="本次修改已固定；继续操作只处理尚未完成的笼位。版本冲突请关闭后核对最新记录。"
          />
        ) : null}
        {animalScopeChanged && !operation.job ? (
          <Alert showIcon type="warning" title="所选笼位的物种已变化，请重新选择物种并核对动物信息。" />
        ) : null}
        <div className="compact-form-row third">
          <SlotStatusSelect
            disabled={frozen}
            id="cage-batch-status"
            value={draft.status}
            onChange={(value) => update("status", value)}
          />
          <Field
            disabled={frozen}
            label="IACUC 编号"
            value={draft.iacuc}
            onChange={(value) => update("iacuc", value)}
          />
          <Field
            disabled={frozen}
            label="项目名称"
            value={draft.project}
            onChange={(value) => update("project", value)}
          />
        </div>
        <div className="compact-form-row half">
          <Field
            disabled={frozen}
            personNames
            label="项目负责人"
            value={draft.pi}
            onChange={(value) => update("pi", value)}
          />
          <Field
            disabled={frozen}
            personNames
            label="实验负责人"
            value={draft.owner}
            onChange={(value) => update("owner", value)}
          />
        </div>
        <div className="compact-form-row third">
          <label htmlFor="cage-batch-species">
            <FormFieldLabel
              label="物种"
              help="填写的动物信息应用到每个选中笼位，留空保留原值。新录入或改为兔的笼位会带入默认品系。"
            />
            <Select
              id="cage-batch-species"
              aria-label="物种"
              disabled={frozen}
              options={[
                { value: "", label: sharedSpecies ? `保留各笼物种（${speciesLabel(sharedSpecies)}）` : "保留各笼物种" },
                ...animalSpeciesOptions,
              ]}
              value={draft.species || ""}
              onChange={changeSpecies}
            />
          </label>
          <Field
            disabled={frozen}
            label="动物数量"
            type="number"
            value={draft.animalCount ?? ""}
            onChange={(value) => update("animalCount", value === "" ? undefined : Number(value))}
          />
          <SexSelect
            id="cage-batch-sex"
            disabled={frozen}
            preserveExisting
            value={draft.animalSex || ""}
            onChange={(value) => update("animalSex", value || undefined)}
          />
        </div>
        <div className={`compact-form-row ${species === "monkey" ? "third" : "half"}`}>
          <CageStrainInput
            key={species}
            species={species}
            disabled={frozen || !species}
            placeholder={species ? "留空保留各笼品系" : "请先选择统一物种"}
            value={strainEdit ? (strainEdit.value ?? "") : (prefilledStrain ?? "")}
            onChange={(value) =>
              setStrainEdit(value || prefilledStrain ? { species, value: value || null } : undefined)
            }
          />
          <Field
            disabled={frozen}
            label="规格（体重/日龄）"
            value={draft.specification ?? ""}
            onChange={(value) => update("specification", value || undefined)}
          />
          {species === "monkey" ? (
            <Field
              disabled={frozen}
              label="出生日期"
              type="date"
              max={today}
              value={draft.birthDate || ""}
              onChange={(value) => update("birthDate", value || undefined)}
            />
          ) : null}
        </div>
        <div className="compact-form-row third">
          <Field
            disabled={frozen}
            label="开始日期"
            type="date"
            value={draft.startDate}
            onChange={(value) => update("startDate", value)}
          />
          <Field
            disabled={frozen}
            label="饲养周期（天）"
            type="number"
            value={draft.feedingDays ?? ""}
            onChange={(value) => update("feedingDays", value === "" ? undefined : Number(value))}
          />
          <Field
            disabled={frozen}
            label="结束日期"
            type="date"
            value={draft.endDate}
            onChange={(value) => update("endDate", value)}
          />
        </div>
        <label htmlFor="cage-batch-notes">
          备注
          <Input.TextArea
            aria-label="备注"
            id="cage-batch-notes"
            rows={3}
            disabled={frozen}
            value={draft.notes}
            onChange={(event) => update("notes", event.target.value)}
          />
        </label>
      </div>
      <div className="modal-shell-actions">
        <ActionButton
          tone="destructive"
          disabled={operation.busy || operation.job?.kind === "save"}
          loading={operation.busy && operation.job?.kind === "clear"}
          onClick={() =>
            operation.job?.kind === "clear" || confirmClear
              ? void operation.run("clear", () => prepare("clear"))
              : setConfirmClear(true)
          }
        >
          {operation.job?.kind === "clear" ? "继续批量设空" : confirmClear ? "再次点击确认批量设空" : "批量设为空"}
        </ActionButton>
        <ActionButton
          disabled={
            operation.busy || operation.job?.kind === "clear" || (!operation.job && Boolean(animalScopeChanged))
          }
          loading={operation.busy && operation.job?.kind === "save"}
          tone="primary"
          onClick={() => void operation.run("save", () => prepare("save"))}
        >
          {operation.job?.kind === "save" ? "继续批量保存" : "批量保存"}
        </ActionButton>
      </div>
    </ModalShell>
  );
}
