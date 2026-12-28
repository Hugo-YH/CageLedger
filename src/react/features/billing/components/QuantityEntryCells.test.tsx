import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { createQuantityRow } from "../../../../domain/quantitySheets";
import { QuantityEntryCells } from "./QuantityEntryCells";
import type { QuantityRowHandle } from "./quantityEntry";
import { quantitySheetValidationIssues, normalizeQuantitySheet } from "../../../../domain/quantitySheets";
import type { QuantitySheetOpeningBalance } from "../../../../contracts/quantity";

afterEach(() => cleanup());

it("keeps a new first-row date aligned with the month until the user edits it", () => {
  const ref = createRef<QuantityRowHandle>();
  const initial = createQuantityRow("2026-10", true);
  const changed = vi.fn();
  const editor = (month: string, defaultDate?: string) => (
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={initial}
            index={0}
            month={month}
            defaultDate={defaultDate}
            animalDetails
            shortViewport={false}
            showCalculatedPlaceholders
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(editor("2026-10", "2026-10-01"));
  const date = screen.getByLabelText("第 1 行日期");
  fireEvent.focus(date);
  fireEvent.blur(date);
  fireEvent.change(screen.getByLabelText("第 1 行结余笼数"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("第 1 行结余总数"), { target: { value: "8" } });

  rerender(editor("2026-09", "2026-09-01"));
  expect(date).toHaveValue("2026-09-01");
  expect(ref.current?.getRow()).toMatchObject({
    date: "2026-09-01",
    rawDateInput: "2026-09-01",
    cageCount: 3,
    animalCount: 8,
  });
  expect(changed).toHaveBeenCalledTimes(3);

  fireEvent.change(date, { target: { value: "12" } });
  fireEvent.blur(date);
  rerender(editor("2026-08", "2026-08-01"));
  expect(date).toHaveValue("2026-09-12");
  expect(ref.current?.getRow()).toMatchObject({
    date: "2026-09-12",
    rawDateInput: "2026-09-12",
    cageCount: 3,
    animalCount: 8,
  });
});

it("retains a saved first-row date when the month changes", () => {
  const ref = createRef<QuantityRowHandle>();
  const row = { ...createQuantityRow("2026-10", true), cageCount: 4 };
  const changed = vi.fn();
  const edited = vi.fn();
  const editor = (month: string) => (
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={row}
            index={0}
            month={month}
            animalDetails={false}
            shortViewport={false}
            showCalculatedPlaceholders={false}
            onChanged={changed}
            onEdited={edited}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(editor("2026-10"));
  const date = screen.getByLabelText("第 1 行日期");
  fireEvent.focus(date);
  fireEvent.blur(date);
  expect(edited).not.toHaveBeenCalled();
  rerender(editor("2026-09"));
  expect(screen.getByLabelText("第 1 行日期")).toHaveValue("2026-10-01");
  expect(ref.current?.getRow()).toEqual(row);
});

it("prefills untouched day-one counts and removes only the source values when the date changes", () => {
  const ref = createRef<QuantityRowHandle>();
  const row = createQuantityRow("2026-10", true);
  const changed = vi.fn();
  const onOpeningApplied = vi.fn();
  const opening = { date: "2026-09-28", animalCount: 0, cageCount: 7 };
  const editor = (openingBalance?: QuantitySheetOpeningBalance) => (
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={row}
            index={0}
            month="2026-10"
            defaultDate="2026-10-01"
            animalDetails
            openingAnimalDetails
            openingBalance={openingBalance}
            onOpeningApplied={onOpeningApplied}
            shortViewport={false}
            showCalculatedPlaceholders
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(editor());
  const cage = screen.getByLabelText("第 1 行结余笼数");
  const animal = screen.getByLabelText("第 1 行结余总数");
  const date = screen.getByLabelText("第 1 行日期");
  fireEvent.change(cage, { target: { value: "3" } });
  fireEvent.change(cage, { target: { value: "" } });
  rerender(editor(opening));
  expect(animal).toHaveValue(0);
  expect(cage).toHaveValue(null);
  expect(ref.current?.getRow()).toMatchObject({
    date: "2026-10-01",
    animalCount: 0,
    cageCount: null,
    balanceSource: "manual",
  });
  expect(onOpeningApplied).toHaveBeenLastCalledWith(opening);
  expect(changed).toHaveBeenCalledTimes(4);

  fireEvent.change(date, { target: { value: "12" } });
  expect(animal).toHaveValue(null);
  expect(ref.current?.getRow()).toMatchObject({ date: "2026-10-12", animalCount: null, cageCount: null });
  expect(onOpeningApplied).toHaveBeenLastCalledWith(undefined);
  fireEvent.change(date, { target: { value: "1" } });
  expect(animal).toHaveValue(0);
  fireEvent.change(animal, { target: { value: "9" } });
  rerender(editor({ date: "2026-09-29", animalCount: 12, cageCount: 4 }));
  expect(animal).toHaveValue(9);
  expect(cage).toHaveValue(null);
  expect(onOpeningApplied).toHaveBeenLastCalledWith(undefined);
});

it("does not apply an opening animal count until the sheet enables animal details", () => {
  const ref = createRef<QuantityRowHandle>();
  const row = createQuantityRow("2026-10", true);
  const opening = { date: "2026-09-28", animalCount: 8, cageCount: 2 };
  const onOpeningApplied = vi.fn();
  const changed = vi.fn();
  const editor = (animalDetails: boolean, openingAnimalDetails = animalDetails, singleHousing = false) => (
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={row}
            index={0}
            month="2026-10"
            openingBalance={opening}
            openingAnimalDetails={openingAnimalDetails}
            singleHousing={singleHousing}
            onOpeningApplied={onOpeningApplied}
            animalDetails={animalDetails}
            shortViewport={false}
            showCalculatedPlaceholders
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(editor(false));
  expect(screen.getByLabelText("第 1 行结余笼数")).toHaveValue(2);
  expect(ref.current?.getRow()).toMatchObject({ animalCount: null, cageCount: 2 });
  rerender(editor(true, false));
  expect(screen.getByLabelText("第 1 行结余总数")).toHaveValue(null);
  rerender(editor(true));
  expect(screen.getByLabelText("第 1 行结余总数")).toHaveValue(8);
  rerender(editor(false));
  expect(ref.current?.getRow()).toMatchObject({ animalCount: null, cageCount: 2 });

  rerender(editor(true));
  fireEvent.change(screen.getByLabelText("第 1 行结余总数"), { target: { value: "4" } });
  rerender(editor(false));
  rerender(editor(true));
  expect(screen.getByLabelText("第 1 行结余总数")).toHaveValue(4);
  expect(ref.current?.getRow().cageCount).toBe(2);
  rerender(editor(true, true, true));
  const cages = screen.getByLabelText("第 1 行结余笼数");
  expect(cages).toHaveAttribute("placeholder", "4");
  expect(ref.current?.getRow().cageCount).toBeNull();
  fireEvent.change(cages, { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("第 1 行结余总数"), { target: { value: "5" } });
  expect(ref.current?.getRow()).toMatchObject({ animalCount: 5, cageCount: 0 });
});

it("keeps date and transfer edits local while only numeric changes notify balance propagation", () => {
  const ref = createRef<QuantityRowHandle>();
  const changed = vi.fn();
  render(
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={{
              ...createQuantityRow("2026-10", true),
              addedCount: 1,
              addedType: "转入",
              removedCount: 1,
              removedType: "转出",
            }}
            index={0}
            animalDetails
            month="2026-10"
            shortViewport={false}
            showCalculatedPlaceholders
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>,
  );
  expect(changed).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox", { name: "第 1 行转入伦理号" })).toHaveAttribute("placeholder", "转出 IACUC");
  expect(screen.getByRole("textbox", { name: "第 1 行转出伦理号" })).toHaveAttribute("placeholder", "转入 IACUC");
  fireEvent.change(screen.getByRole("textbox", { name: "第 1 行日期" }), { target: { value: "2026-10-12" } });
  fireEvent.change(screen.getByRole("textbox", { name: "第 1 行转入伦理号" }), { target: { value: "Z-IN" } });
  fireEvent.change(screen.getByRole("textbox", { name: "第 1 行转出伦理号" }), { target: { value: "Z-OUT" } });
  expect(changed).toHaveBeenCalledOnce();
  expect(ref.current?.getRow()).toMatchObject({
    date: "2026-10-12",
    transferInFromIacuc: "Z-IN",
    transferOutToIacuc: "Z-OUT",
  });

  for (const [field, value] of [
    ["增加", "5"],
    ["减少", "2"],
    ["结余总数", "9"],
    ["结余笼数", "3"],
  ]) {
    fireEvent.change(screen.getByRole("spinbutton", { name: `第 1 行${field}` }), { target: { value } });
  }
  expect(changed).toHaveBeenCalledTimes(5);
  act(() => ref.current?.setCalculated(99, 33));
  expect(changed).toHaveBeenCalledTimes(5);
  expect(ref.current?.getRow()).toMatchObject({ addedCount: 5, removedCount: 2, animalCount: 9, cageCount: 3 });
});

it("unmounts animal controls without discarding row values or its live save handle", () => {
  const ref = createRef<QuantityRowHandle>();
  const changed = vi.fn();
  const row = { ...createQuantityRow("2026-10", true), addedType: "转入", removedType: "转出" };
  const editor = (animalDetails: boolean) => (
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={row}
            index={0}
            month="2026-10"
            shortViewport={false}
            showCalculatedPlaceholders
            animalDetails={animalDetails}
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(editor(true));
  for (const [label, value] of [
    ["增加", "8"],
    ["减少", "2"],
    ["结余总数", "6"],
    ["转入伦理号", "Z-IN"],
    ["转出伦理号", "Z-OUT"],
  ]) {
    fireEvent.change(screen.getByLabelText(`第 1 行${label}`), { target: { value } });
  }
  const snapshot = ref.current?.getRow();
  rerender(editor(false));
  for (const label of ["增加", "减少", "结余总数", "增加类型", "减少类型", "转入伦理号", "转出伦理号"]) {
    expect(screen.queryByLabelText(`第 1 行${label}`)).not.toBeInTheDocument();
  }
  expect(ref.current?.getRow()).toEqual(snapshot);
  fireEvent.change(screen.getByLabelText("第 1 行结余笼数"), { target: { value: "3" } });
  expect(ref.current?.getRow()).toMatchObject({ ...snapshot, cageCount: 3 });
  rerender(editor(true));
  for (const [label, value] of [
    ["增加", 8],
    ["减少", 2],
    ["结余总数", 6],
  ] as const) {
    expect(screen.getByLabelText(`第 1 行${label}`)).toHaveValue(value);
  }
  expect(screen.getByLabelText("第 1 行转入伦理号")).toHaveValue("Z-IN");
  expect(screen.getByLabelText("第 1 行转出伦理号")).toHaveValue("Z-OUT");
  expect(screen.getByLabelText("第 1 行结余笼数")).toHaveValue(3);
});

it("associates a transfer error with its input and clears only the edited row error without publishing the draft", () => {
  const ref = createRef<QuantityRowHandle>();
  const changed = vi.fn();
  const row = {
    ...createQuantityRow("2026-10", true),
    addedCount: 1,
    addedType: "转入",
    removedCount: 1,
    removedType: "转出",
  };
  render(
    <table>
      <tbody>
        <tr>
          <QuantityEntryCells
            ref={ref}
            row={row}
            index={0}
            animalDetails
            month="2026-10"
            shortViewport={false}
            showCalculatedPlaceholders
            onChanged={changed}
          />
        </tr>
      </tbody>
    </table>,
  );
  const issues = quantitySheetValidationIssues(
    normalizeQuantitySheet({ month: "2026-10", roomId: "room", iacuc: "Z1", billingUnit: "animal_day", rows: [row] }),
  );
  act(() => ref.current?.setValidationIssues?.(issues));
  const input = screen.getByLabelText("第 1 行转入伦理号");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)).toHaveTextContent("转入请填写伦理号");
  fireEvent.change(input, { target: { value: "Z-IN" } });
  expect(input).not.toHaveAttribute("aria-invalid");
  expect(screen.getByLabelText("第 1 行转出伦理号")).toHaveAttribute("aria-invalid", "true");
  expect(ref.current?.getRow().transferInFromIacuc).toBe("Z-IN");
  expect(changed).toHaveBeenCalledOnce();
  const animalCount = screen.getByLabelText("第 1 行结余总数");
  expect(animalCount).toHaveAttribute("aria-invalid", "true");
  expect(document.getElementById(animalCount.getAttribute("aria-describedby")!)).toHaveTextContent(
    "按只/天计费房间必须填写动物结余总数",
  );
  fireEvent.change(animalCount, { target: { value: "2" } });
  expect(animalCount).not.toHaveAttribute("aria-invalid");
  expect(changed).toHaveBeenCalledTimes(2);

  const removedCount = screen.getByLabelText("第 1 行减少");
  fireEvent.change(removedCount, { target: { value: "0" } });
  expect(screen.queryByLabelText("第 1 行转出伦理号")).not.toBeInTheDocument();
  fireEvent.change(removedCount, { target: { value: "2" } });
  expect(screen.getByLabelText("第 1 行转出伦理号")).not.toHaveAttribute("aria-invalid");
});

it("keeps native integer validation, calculated hints and the live save handle on mobile", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 767px"),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const ref = createRef<QuantityRowHandle>();
  const row = createQuantityRow("2026-10", true);
  const onEdited = vi.fn();
  try {
    render(
      <table>
        <tbody>
          <tr>
            <QuantityEntryCells
              mobile
              ref={ref}
              row={row}
              index={0}
              month="2026-10"
              animalDetails
              shortViewport={false}
              showCalculatedPlaceholders
              onChanged={vi.fn()}
              onEdited={onEdited}
            />
          </tr>
        </tbody>
      </table>,
    );
    act(() => ref.current?.setCalculated(8, 3));
    const cage = screen.getByLabelText<HTMLInputElement>("第 1 行结余笼数");
    expect(cage).toHaveAttribute("placeholder", "3");
    expect(cage).toHaveAttribute("inputmode", "numeric");
    expect(onEdited).not.toHaveBeenCalled();
    fireEvent.change(cage, { target: { value: "2.5" } });
    expect(cage.validity.stepMismatch).toBe(true);
    fireEvent.change(cage, { target: { value: "5" } });
    expect(cage.validity.valid).toBe(true);
    expect(ref.current?.getRow().cageCount).toBe(5);
    expect(onEdited).toHaveBeenCalledTimes(2);
    act(() =>
      ref.current?.setValidationIssues?.([{ field: "animalCount", rowId: row.id, message: "请填写动物结余总数" }]),
    );
    expect(screen.getByLabelText("第 1 行结余总数")).toHaveAccessibleDescription("请填写动物结余总数");
  } finally {
    vi.unstubAllGlobals();
  }
});
