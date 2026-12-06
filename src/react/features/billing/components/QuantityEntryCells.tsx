import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Button, Calendar, Input, Popover, Select } from "antd";
import dayjs from "dayjs";

import type { QuantitySheetOpeningBalance, QuantitySheetRow } from "../../../api/contracts";
import type { QuantitySheetValidationIssue } from "../../../../domain/quantitySheets";
import { quantityValidationProps } from "../quantityValidation";
import { QuantityFieldError } from "./QuantityFieldError";
import {
  monthEnd,
  normalizeEditorDate,
  QUANTITY_ROWS_PER_PAGE,
  quantityTabTarget,
  type QuantityRowHandle,
} from "./quantityEntry";

const relatedValidationFields: Partial<Record<keyof QuantitySheetRow, QuantitySheetValidationIssue["field"][]>> = {
  addedCount: ["addedType", "transferInFromIacuc"],
  removedCount: ["removedType", "transferOutToIacuc"],
  addedType: ["transferInFromIacuc"],
  removedType: ["transferOutToIacuc"],
};

export const QuantityEntryCells = memo(
  forwardRef<
    QuantityRowHandle,
    {
      row: QuantitySheetRow;
      index: number;
      defaultDate?: string;
      openingBalance?: QuantitySheetOpeningBalance;
      openingAnimalDetails?: boolean;
      onOpeningApplied?: (opening?: QuantitySheetOpeningBalance) => void;
      animalDetails: boolean;
      month: string;
      shortViewport: boolean;
      showCalculatedPlaceholders: boolean;
      onChanged: () => void;
    }
  >(function QuantityEntryCells(
    {
      row: initial,
      index,
      defaultDate,
      openingBalance,
      openingAnimalDetails = false,
      onOpeningApplied,
      animalDetails,
      month,
      shortViewport,
      showCalculatedPlaceholders,
      onChanged,
    },
    ref,
  ) {
    // Animal inputs can unmount while the row draft and live save handle stay intact.
    const [row, setRow] = useState(initial);
    const [dateEdited, setDateEdited] = useState(false);
    const [balanceEdited, setBalanceEdited] = useState({ animalCount: false, cageCount: false });
    const [validationIssues, setValidationIssues] = useState<QuantitySheetValidationIssue[]>([]);
    const clearValidationIssue = useCallback((field: QuantitySheetValidationIssue["field"]) => {
      setValidationIssues((current) =>
        current.some((issue) => issue.field === field) ? current.filter((issue) => issue.field !== field) : current,
      );
    }, []);
    const validation = (field: QuantitySheetValidationIssue["field"]) =>
      quantityValidationProps(validationIssues, { field, rowId: row.id });
    const fieldError = (field: QuantitySheetValidationIssue["field"]) => (
      <QuantityFieldError issues={validationIssues} target={{ field, rowId: row.id }} />
    );
    const [calculated, setCalculated] = useState({
      animals: Number(initial.animalCount || 0),
      cages: Number(initial.cageCount || 0),
    });
    const [datePickerOpen, setDatePickerOpen] = useState(false);
    const datePickerTrigger = useRef<HTMLButtonElement>(null);
    const selectedCalendarDay = useRef<HTMLButtonElement>(null);
    const automaticDate = dateEdited ? undefined : defaultDate;
    const date = automaticDate ?? row.date;
    const opening = date === `${month}-01` ? openingBalance : undefined;
    const openingAnimals =
      openingAnimalDetails && !balanceEdited.animalCount && row.animalCount == null ? opening?.animalCount : undefined;
    const openingCages = !balanceEdited.cageCount && row.cageCount == null ? opening?.cageCount : undefined;
    const appliedOpening = openingAnimals != null || openingCages != null ? opening : undefined;
    const animalCount = row.animalCount ?? openingAnimals ?? null;
    const cageCount = row.cageCount ?? openingCages ?? null;
    const calendarDate = date >= `${month}-01` && date <= monthEnd(month) ? date : `${month}-01`;
    useImperativeHandle(
      ref,
      () => ({
        getRow: () =>
          automaticDate === undefined && !appliedOpening
            ? row
            : {
                ...row,
                date,
                rawDateInput: automaticDate ?? row.rawDateInput,
                animalCount,
                cageCount,
                balanceSource: appliedOpening ? "manual" : row.balanceSource,
              },
        setValidationIssues,
        clearValidationIssue,
        setCalculated: (animals, cages) =>
          setCalculated((current) =>
            current.animals === animals && current.cages === cages ? current : { animals, cages },
          ),
      }),
      [row, automaticDate, appliedOpening, date, animalCount, cageCount, clearValidationIssue],
    );
    const { addedCount, removedCount } = row;
    const hasAddition = (addedCount ?? 0) > 0;
    const hasRemoval = (removedCount ?? 0) > 0;
    useEffect(() => {
      onChanged();
    }, [addedCount, removedCount, animalCount, cageCount, onChanged]);
    useEffect(() => onOpeningApplied?.(appliedOpening), [appliedOpening, onOpeningApplied]);
    const update = (key: keyof QuantitySheetRow, value: string | number | null) => {
      const editsBalance = key === "animalCount" || key === "cageCount";
      if (editsBalance && index === 0) setBalanceEdited((current) => ({ ...current, [key]: true }));
      const affected = (issue: QuantitySheetValidationIssue) =>
        issue.field === key || Boolean(relatedValidationFields[key]?.includes(issue.field));
      setValidationIssues((current) =>
        current.some(affected) ? current.filter((issue) => !affected(issue)) : current,
      );
      setRow((current) => ({
        ...current,
        [key]: value,
        balanceSource: editsBalance ? "manual" : current.balanceSource,
      }));
    };
    const count = (value: string) => (value === "" ? null : Math.max(Number(value), 0));
    const setDate = (rawDateInput: string, date = normalizeEditorDate(rawDateInput, month)) => {
      setDateEdited(true);
      setRow((current) => ({ ...current, rawDateInput, date }));
    };
    const handleTab = (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Tab") return;
      const scope = event.currentTarget.closest(".quantity-entry-wrap");
      if (!(scope instanceof HTMLElement)) return;
      const current =
        event.currentTarget.closest<HTMLElement>('[data-quantity-focusable="true"]') ?? event.currentTarget;
      const next = quantityTabTarget(scope, current, event.shiftKey);
      if (!next) return;
      event.preventDefault();
      (next.querySelector<HTMLElement>("input, button") ?? next).focus({ preventScroll: true });
      // Native focus can reveal only the caret in a horizontally clipped input.
      // Reveal the whole control, including Select's visible shell.
      (next.closest<HTMLElement>(".ant-select") ?? next).scrollIntoView({
        behavior: "instant",
        block: "nearest",
        inline: "nearest",
      });
    };
    return (
      <>
        <td className="quantity-date-cell">
          <div className="quantity-date-field">
            <Input
              name="rowDate"
              aria-label={`第 ${index + 1} 行日期`}
              aria-keyshortcuts="Alt+ArrowDown"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder=""
              value={automaticDate ?? (row.rawDateInput || row.date)}
              onChange={(event) => setDate(event.target.value)}
              onKeyDown={(event) => {
                if (month && event.altKey && event.key === "ArrowDown") {
                  event.preventDefault();
                  datePickerTrigger.current?.focus({ preventScroll: true });
                  setDatePickerOpen(true);
                  return;
                }
                handleTab(event);
              }}
              data-quantity-focusable="true"
              data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
              data-quantity-row={index}
              data-quantity-field="date"
              onBlur={(event) => {
                if (automaticDate !== undefined) return;
                const normalized = normalizeEditorDate(event.currentTarget.value, month);
                if (normalized) setDate(normalized, normalized);
              }}
            />
            <Popover
              open={datePickerOpen}
              onOpenChange={setDatePickerOpen}
              afterOpenChange={(open) => {
                if (open) selectedCalendarDay.current?.focus({ preventScroll: true });
              }}
              trigger="click"
              placement={shortViewport ? "right" : "bottom"}
              destroyOnHidden
              content={
                <div className="quantity-date-calendar">
                  <Calendar
                    fullscreen={false}
                    headerRender={() => <strong>{month}</strong>}
                    value={dayjs(calendarDate)}
                    validRange={[dayjs(`${month}-01`), dayjs(monthEnd(month))]}
                    fullCellRender={(day) => {
                      const value = day.format("YYYY-MM-DD");
                      return (
                        <Button
                          size="small"
                          type={value === date ? "primary" : "text"}
                          aria-label={value}
                          ref={value === calendarDate ? selectedCalendarDay : undefined}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              setDatePickerOpen(false);
                              datePickerTrigger.current?.focus({ preventScroll: true });
                            }
                          }}
                          disabled={value < `${month}-01` || value > monthEnd(month)}
                        >
                          {day.date()}
                        </Button>
                      );
                    }}
                    onSelect={(date, info) => {
                      if (info.source !== "date") return;
                      const value = date.format("YYYY-MM-DD");
                      setDate(value, value);
                      setDatePickerOpen(false);
                      datePickerTrigger.current?.focus({ preventScroll: true });
                    }}
                  />
                </div>
              }
            >
              <Button
                ref={datePickerTrigger}
                aria-label={`选择第 ${index + 1} 行日期`}
                className="quantity-date-picker-button"
                htmlType="button"
                icon={<CalendarIcon />}
                size="small"
                type="text"
                disabled={!month}
                aria-expanded={datePickerOpen}
              />
            </Popover>
          </div>
        </td>
        <td className="quantity-change-cell animal-detail-col">
          {animalDetails ? (
            <div className="quantity-change-editor">
              <Input
                aria-label={`第 ${index + 1} 行增加`}
                type="number"
                min="0"
                value={row.addedCount ?? ""}
                onChange={(event) => update("addedCount", count(event.target.value))}
                onKeyDown={handleTab}
                data-quantity-focusable="true"
                data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                data-quantity-row={index}
                data-quantity-field="addedCount"
              />
              {hasAddition ? (
                <>
                  <Select
                    {...validation("addedType")}
                    aria-label={`第 ${index + 1} 行增加类型`}
                    className="quantity-type-select"
                    placeholder="类型"
                    popupMatchSelectWidth={false}
                    options={[
                      { label: "购入", value: "购入" },
                      { label: "转入", value: "转入" },
                      { label: "分笼", value: "分笼" },
                    ]}
                    value={row.addedType || undefined}
                    onChange={(value) => update("addedType", value)}
                    onKeyDown={handleTab}
                    data-quantity-focusable="true"
                    data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                    data-quantity-row={index}
                    data-quantity-field="addedType"
                  />
                  {fieldError("addedType")}
                  {row.addedType === "转入" ? (
                    <>
                      <Input
                        {...validation("transferInFromIacuc")}
                        className="iacuc-lookup"
                        aria-label={`第 ${index + 1} 行转入伦理号`}
                        placeholder="转出 IACUC"
                        value={row.transferInFromIacuc}
                        onChange={(event) => update("transferInFromIacuc", event.target.value.toUpperCase())}
                        onKeyDown={handleTab}
                        data-quantity-focusable="true"
                        data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                        data-quantity-row={index}
                        data-quantity-field="addedTransferIn"
                      />
                      {fieldError("transferInFromIacuc")}
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </td>
        <td className="quantity-change-cell animal-detail-col">
          {animalDetails ? (
            <div className="quantity-change-editor">
              <Input
                aria-label={`第 ${index + 1} 行减少`}
                type="number"
                min="0"
                value={row.removedCount ?? ""}
                onChange={(event) => update("removedCount", count(event.target.value))}
                onKeyDown={handleTab}
                data-quantity-focusable="true"
                data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                data-quantity-row={index}
                data-quantity-field="removedCount"
              />
              {hasRemoval ? (
                <>
                  <Select
                    {...validation("removedType")}
                    aria-label={`第 ${index + 1} 行减少类型`}
                    className="quantity-type-select"
                    placeholder="类型"
                    popupMatchSelectWidth={false}
                    options={[
                      { label: "取材", value: "取材" },
                      { label: "死亡", value: "死亡" },
                      { label: "转出", value: "转出" },
                    ]}
                    value={row.removedType || undefined}
                    onChange={(value) => update("removedType", value)}
                    onKeyDown={handleTab}
                    data-quantity-focusable="true"
                    data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                    data-quantity-row={index}
                    data-quantity-field="removedType"
                  />
                  {fieldError("removedType")}
                  {row.removedType === "转出" ? (
                    <>
                      <Input
                        {...validation("transferOutToIacuc")}
                        className="iacuc-lookup"
                        aria-label={`第 ${index + 1} 行转出伦理号`}
                        placeholder="转入 IACUC"
                        value={row.transferOutToIacuc}
                        onChange={(event) => update("transferOutToIacuc", event.target.value.toUpperCase())}
                        onKeyDown={handleTab}
                        data-quantity-focusable="true"
                        data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                        data-quantity-row={index}
                        data-quantity-field="removedTransferOut"
                      />
                      {fieldError("transferOutToIacuc")}
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </td>
        <td className="animal-detail-col">
          {animalDetails ? (
            <>
              <Input
                {...validation("animalCount")}
                className="quantity-balance-input"
                aria-label={`第 ${index + 1} 行结余总数`}
                type="number"
                min="0"
                placeholder={showCalculatedPlaceholders && calculated.animals > 0 ? String(calculated.animals) : ""}
                value={animalCount ?? ""}
                onChange={(event) => update("animalCount", count(event.target.value))}
                onKeyDown={handleTab}
                data-quantity-focusable="true"
                data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
                data-quantity-row={index}
                data-quantity-field="animalCount"
              />
              {fieldError("animalCount")}
            </>
          ) : null}
        </td>
        <td>
          <Input
            className="quantity-balance-input"
            aria-label={`第 ${index + 1} 行结余笼数`}
            type="number"
            min="0"
            placeholder={showCalculatedPlaceholders && calculated.cages > 0 ? String(calculated.cages) : ""}
            value={cageCount ?? ""}
            onChange={(event) => update("cageCount", count(event.target.value))}
            onKeyDown={handleTab}
            data-quantity-focusable="true"
            data-quantity-page={Math.floor(index / QUANTITY_ROWS_PER_PAGE)}
            data-quantity-row={index}
            data-quantity-field="cageCount"
          />
        </td>
      </>
    );
  }),
);
function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 2h2v3h6V2h2v3h3v17H4V5h3zm11 8H6v10h12zM6 7v1h12V7z" />
    </svg>
  );
}
