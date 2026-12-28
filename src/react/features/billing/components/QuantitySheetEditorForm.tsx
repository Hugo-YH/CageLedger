import { QuantityPurchases } from "./QuantityPurchases";
import { InfoCircleFilled, LockOutlined } from "@ant-design/icons";
import { PersonNamesInput } from "../../../components/ui/PersonNamesInput";
import { formatPersonNames } from "../../../../domain/personNames";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, DatePicker, Input, Popover, Select, Space, Tag, Typography, type InputRef } from "antd";
import dayjs from "dayjs";
import type { QuantitySheetOpeningBalance, SessionUser } from "../../../api/contracts";
import { createQuantityRow } from "../../../../domain/quantitySheets";
import { HelpPopover, ReadOnlyInput } from "../../../components/ui";
import { QuantityDetailsToolbar } from "./QuantityEditorNavigation";
import { QuantityMobileFields } from "./QuantityMobileFields";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";
import { QUANTITY_ROWS_PER_PAGE, quantityAutoFillState } from "../quantitySheetEditorModel";
import { quantityValidationProps } from "../quantityValidation";
import { QuantityFieldError } from "./QuantityFieldError";
import { QuantityBillingOptions } from "./QuantityBillingOptions";
import { QuantityEditorPages } from "./QuantityEditorPages";
import { QuantityIacucValidity } from "./QuantityIacucValidity";
import { QuantityPaperUpload } from "./QuantityPaperUpload";

export function QuantitySheetEditorForm({
  editor,
  user,
  mode,
  onEdited,
}: {
  editor: QuantitySheetEditor;
  user: SessionUser;
  mode: "entry" | "saved";
  onEdited?: () => void;
}) {
  const {
    draft,
    setDraft,
    openingBalance,
    editorRows,
    setEditorRows,
    notice,
    noticeKind,
    iacucLookup,
    iacucOptions,
    iacucMatch,
    piHistory,
    previousPi,
    piHint,
    rooms,
    selectedRoom,
    chooseRoom,
    setField,
    requestSave,
    rowRefs,
    recalculate,
    animalDetails,
    validationIssues,
    validationRowsExpanded,
    validateEditor,
    restoreSourceField,
  } = editor;
  const mobile = useIsMobileLayout();
  const form = useRef<HTMLFormElement>(null);
  const [appliedOpening, setAppliedOpening] = useState<QuantitySheetOpeningBalance>();
  const shortViewport = useMediaQuery("(max-height: 500px)");
  const confirming = Boolean(editor.confirmSave);
  const wasConfirming = useRef(confirming);
  useLayoutEffect(() => {
    // Save failures return from the confirmation dialog without a field to focus.
    if (!mobile && wasConfirming.current && !confirming && notice && noticeKind === "error") {
      form.current?.scrollIntoView({ block: "start", behavior: "instant" });
    }
    wasConfirming.current = confirming;
  }, [confirming, mobile, notice, noticeKind]);
  const sourceMatch =
    iacucMatch?.iacuc.trim().toUpperCase() === draft.iacuc.trim().toUpperCase() ? iacucMatch : undefined;
  function changeIacuc(raw: string) {
    const value = raw.toUpperCase();
    setField("iacuc", value);
    if (!value.trim()) setDraft((current) => ({ ...current, project: "", pi: "", owner: "", funding: "" }));
  }
  const header = (
    <>
      {notice && <Alert role={noticeKind === "error" ? "alert" : "status"} showIcon type={noticeKind} title={notice} />}
      {iacucLookup.error && <Alert role="alert" showIcon type="error" title={iacucLookup.error} />}
    </>
  );
  return (
    <>
      {mobile && header}
      {mobile && (
        <QuantityMobileFields
          editor={editor}
          manager={user.displayName}
          onSubmit={() => form.current?.requestSubmit()}
          changeIacuc={changeIacuc}
        />
      )}
      <form
        ref={form}
        id="quantity-sheet-entry-form"
        className={`${mobile || mode === "entry" ? "panel large " : ""}quantity-editor-panel quantity-entry-panel`}
        onSubmit={requestSave}
        onInvalidCapture={(event) => validateEditor(event.currentTarget)}
      >
        {!mobile && header}
        <div className="quantity-sheet-fields">
          {!mobile && (
            <>
              <div className="quantity-field-cluster">
                <div className="field-cluster-head">
                  <h3 data-quantity-section="basic" tabIndex={-1}>
                    基础信息
                  </h3>
                  <HelpPopover label="基础信息说明">月份和房间决定计费口径</HelpPopover>
                </div>
                <div className="field-cluster-body quantity-field-group quantity-field-group-basic">
                  <label
                    className="field-required quantity-ant-field quantity-ant-field-required"
                    htmlFor="quantity-sheet-month"
                  >
                    <span>月份</span>
                    <DatePicker
                      {...quantityValidationProps(validationIssues, { field: "month" })}
                      aria-label="月份"
                      aria-required
                      id="quantity-sheet-month"
                      picker="month"
                      format="YYYY-MM"
                      popupAlign={
                        shortViewport
                          ? { offset: [0, 0], overflow: { adjustX: 1, adjustY: 1, shiftX: true, shiftY: true } }
                          : undefined
                      }
                      styles={
                        shortViewport ? { popup: { container: { maxHeight: "100dvh", overflowY: "auto" } } } : undefined
                      }
                      value={draft.month ? dayjs(draft.month) : null}
                      disabledDate={(current) => current.isAfter(dayjs(), "month")}
                      onChange={(date) => setField("month", date ? date.format("YYYY-MM") : "")}
                    />
                    <QuantityFieldError issues={validationIssues} target={{ field: "month" }} />
                  </label>
                  <ReadOnlyField label="登记人员" value={user.displayName} />
                  <label
                    className="field-required quantity-ant-field quantity-ant-field-required"
                    htmlFor="quantity-sheet-room"
                  >
                    <span>房间号</span>
                    <Select
                      {...quantityValidationProps(validationIssues, { field: "roomId" })}
                      aria-label="房间号"
                      aria-required
                      className="quantity-room-select"
                      id="quantity-sheet-room"
                      options={[
                        { value: "", label: "请选择房间号" },
                        ...rooms.map((room) => ({ value: room.id, label: room.name })),
                      ]}
                      value={draft.roomId}
                      onChange={chooseRoom}
                    />
                    <QuantityFieldError issues={validationIssues} target={{ field: "roomId" }} />
                  </label>
                  <ReadOnlyField
                    label="房间管理员"
                    value={selectedRoom?.roomManager || ""}
                    placeholder={draft.roomId ? "该房间未配置管理员" : "请先选择房间"}
                  />
                </div>
                <div className="quantity-room-context" aria-live="polite">
                  <strong>房间计费</strong>
                  {selectedRoom && editor.billingProfile ? (
                    <>
                      <span>
                        {editor.billingProfile.facilityLabel} · {editor.billingProfile.item} ·{" "}
                        {editor.billingProfile.customerLabel}
                      </span>
                      <Tag color="blue">
                        {editor.unit === "animal_day" ? "按只/天计费，动物数量必填" : "按笼/天计费"}
                      </Tag>
                      {selectedRoom.singleHousing && animalDetails && <span>笼数留空时按一只一笼补齐</span>}
                    </>
                  ) : (
                    <span>{draft.roomId ? "未找到房间配置" : "选择房间后显示计费项目和单位"}</span>
                  )}
                </div>
              </div>
              <div className="quantity-field-cluster">
                <div className="field-cluster-head">
                  <h3 data-quantity-section="project" tabIndex={-1}>
                    项目与伦理
                  </h3>
                </div>
                <div className="field-cluster-body quantity-field-group quantity-field-group-project">
                  <label className="field-required quantity-ant-field quantity-ant-field-required quantity-iacuc-field">
                    <span>IACUC 编号</span>
                    <Input
                      {...quantityValidationProps(validationIssues, { field: "iacuc" })}
                      aria-label="IACUC 编号"
                      placeholder="输入编号匹配项目信息"
                      list="quantity-iacuc-options"
                      value={draft.iacuc}
                      required
                      onChange={(event) => changeIacuc(event.target.value)}
                      onBlur={(event) => void iacucLookup.apply(event.target.value)}
                    />
                    <QuantityFieldError issues={validationIssues} target={{ field: "iacuc" }} />
                    <datalist id="quantity-iacuc-options">
                      {iacucOptions.map((item, index) => (
                        <option key={`${item.iacuc}-${item.project}-${item.pi}-${index}`} value={item.iacuc}>
                          {item.project || formatPersonNames(item.pi)}
                        </option>
                      ))}
                    </datalist>
                    <QuantityIacucValidity
                      code={draft.iacuc}
                      month={draft.month}
                      match={iacucMatch}
                      checked={iacucLookup.checked}
                      failed={iacucLookup.failed}
                    />
                  </label>
                  <AutoFilledField
                    label="项目名称"
                    value={draft.project}
                    source={sourceMatch?.project}
                    matched={Boolean(sourceMatch)}
                    onRestore={() => restoreSourceField("project")}
                    onChange={(value) => setField("project", value)}
                  />
                  <AutoFilledField
                    label="支撑经费"
                    value={draft.funding}
                    source={sourceMatch?.funding}
                    matched={Boolean(sourceMatch)}
                    onRestore={() => restoreSourceField("funding")}
                    onChange={(value) => setField("funding", value)}
                  />
                  <AutoFilledField
                    personNames
                    label="项目负责人"
                    value={draft.pi}
                    source={sourceMatch?.pi}
                    matched={Boolean(sourceMatch)}
                    onRestore={() => restoreSourceField("pi")}
                    onChange={(value) => setField("pi", value)}
                    hint={
                      piHint
                        ? {
                            title: (
                              <Space size={6}>
                                <InfoCircleFilled className="quantity-pi-hint-icon" />
                                <span>项目负责人与 IACUC 登记不一致</span>
                              </Space>
                            ),
                            content: (
                              <div className="quantity-pi-history-hint">
                                <Typography.Paragraph type="secondary" className="quantity-pi-hint-text">
                                  {piHistory.data?.item?.month} 该伦理号最近一次按「{previousPi}」结算，与 IACUC
                                  登记的「
                                  {formatPersonNames(iacucMatch?.pi)}」不一致，请确认后修改。
                                </Typography.Paragraph>
                                <div className="quantity-pi-hint-actions">
                                  <Button size="small" type="primary" onClick={() => setField("pi", previousPi)}>
                                    带入「{previousPi}」
                                  </Button>
                                </div>
                              </div>
                            ),
                          }
                        : undefined
                    }
                  />
                  <AutoFilledField
                    personNames
                    label="实验负责人"
                    value={draft.owner}
                    source={sourceMatch?.owner}
                    matched={Boolean(sourceMatch)}
                    onRestore={() => restoreSourceField("owner")}
                    onChange={(value) => setField("owner", value)}
                  />
                </div>
              </div>
            </>
          )}
          <QuantityPaperUpload
            key={draft.id}
            files={editor.paperFiles}
            onFiles={editor.setPaperFiles}
            saved={editor.savedPaperAttachment}
            savedUpdatedAt={draft.updatedAt || undefined}
            disabled={Boolean(draft.lockedForSettlement || editor.confirmSave) || editor.save.isPending}
          />
          <QuantityBillingOptions editor={editor} />
        </div>
        <QuantityPurchases editor={editor} />
        <QuantityDetailsToolbar
          mobile={mobile}
          rowCount={editorRows.length}
          openingNotice={
            openingBalance && openingBalance === appliedOpening ? (
              <Typography.Text type="secondary" role="status">
                已带入上月结余（登记至 {openingBalance.date}）
              </Typography.Text>
            ) : null
          }
          onAdd={() =>
            setEditorRows((rows) => [
              ...rows,
              ...Array.from({ length: QUANTITY_ROWS_PER_PAGE }, () => createQuantityRow(draft.month)),
            ])
          }
        />
        <QuantityEditorPages
          rows={editorRows}
          month={draft.month}
          defaultFirstDate={mode === "entry" ? (draft.month ? `${draft.month}-01` : "") : undefined}
          openingBalance={openingBalance}
          openingAnimalDetails={animalDetails}
          singleHousing={selectedRoom?.singleHousing && animalDetails}
          onOpeningApplied={setAppliedOpening}
          animalDetails={animalDetails || validationRowsExpanded}
          showCalculatedPlaceholders={mode === "entry"}
          rowRefs={rowRefs}
          onChanged={recalculate}
          onEdited={onEdited}
        />
      </form>
    </>
  );
}

function AutoFilledField({
  label,
  value,
  onChange,
  hint,
  source,
  matched,
  onRestore,
  personNames = false,
}: {
  personNames?: boolean;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: { title?: ReactNode; content: ReactNode };
  source?: string;
  matched: boolean;
  onRestore: () => void;
}) {
  const id = useId();
  const inputRef = useRef<InputRef>(null);
  const { label: sourceLabel, canRestore } = quantityAutoFillState(value, source, matched, personNames);
  const sourceId = `${id}-source`;
  const inputProps = {
    ref: inputRef,
    id,
    "aria-label": label,
    "aria-describedby": sourceLabel ? sourceId : undefined,
    placeholder: sourceLabel ? undefined : "待匹配",
    variant: "underlined" as const,
    value,
  };
  const input = personNames ? (
    <PersonNamesInput {...inputProps} onChange={onChange} />
  ) : (
    <Input {...inputProps} onChange={(event) => onChange(event.target.value)} />
  );
  return (
    <div className="quantity-ant-field quantity-auto-field">
      <label htmlFor={id}>
        {label}
        {sourceLabel ? (
          <Tag
            id={sourceId}
            variant="filled"
            color={matched && source?.trim() ? "blue" : undefined}
            className="quantity-field-source"
            title={matched ? "与当前 IACUC 来源比较，可按实际情况修订" : "尚未匹配当前 IACUC"}
          >
            {sourceLabel}
          </Tag>
        ) : null}
      </label>
      {hint ? (
        <Popover placement="top" open title={hint.title} content={hint.content}>
          {input}
        </Popover>
      ) : (
        input
      )}
      {canRestore ? (
        <Button
          htmlType="button"
          type="link"
          size="small"
          className="quantity-restore-source"
          aria-label={`恢复${label}来源值`}
          onClick={() => {
            onRestore();
            inputRef.current?.focus();
          }}
        >
          恢复来源值
        </Button>
      ) : null}
    </div>
  );
}

function ReadOnlyField({ label, value, placeholder }: { label: string; value: string; placeholder?: string }) {
  const id = useId();
  return (
    <div className="quantity-ant-field">
      <label htmlFor={id}>
        {label}
        <Tag aria-hidden="true" variant="filled" className="quantity-field-source" icon={<LockOutlined />} />
      </label>
      <ReadOnlyInput
        id={id}
        variant="filled"
        value={value}
        placeholder={placeholder || "-"}
        title="系统自动填写"
        style={{ color: "var(--text)" }}
        disabled
      />
    </div>
  );
}
