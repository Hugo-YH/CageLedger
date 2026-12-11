import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createQuantitySheet } from "../../../../domain/quantitySheets";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";
import type { SessionUser } from "../../../api/contracts";
import { QuantitySheetEditorForm } from "./QuantitySheetEditorForm";
import { focusQuantityValidationIssue } from "../quantityValidation";

vi.mock("./QuantityEditorPages", () => ({ QuantityEditorPages: () => null }));
vi.mock("./QuantityBillingOptions", () => ({ QuantityBillingOptions: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const user = { displayName: "当前登记人员" } as SessionUser;
function editorFixture() {
  return {
    draft: createQuantitySheet("2026-10"),
    setDraft: vi.fn(),
    setEditorRows: vi.fn(),
    editorRows: [],
    notice: "",
    noticeKind: "info",
    paperFiles: [],
    setPaperFiles: vi.fn(),
    save: { isPending: false },
    iacucLookup: { error: "", apply: vi.fn() },
    iacucOptions: [],
    iacucMatch: undefined,
    piHistory: {},
    previousPi: "",
    piHint: false,
    rooms: [],
    selectedRoom: undefined,
    chooseRoom: vi.fn(),
    setField: vi.fn(),
    requestSave: vi.fn(),
    rowRefs: { current: [] },
    recalculate: vi.fn(),
    animalDetails: false,
    validationIssues: [],
    validationRowsExpanded: false,
    validateEditor: vi.fn(),
    restoreSourceField: vi.fn(),
  } as unknown as QuantitySheetEditor;
}
function form(editor: QuantitySheetEditor) {
  return <QuantitySheetEditorForm editor={editor} user={user} mode="entry" />;
}
function sourceField(label: string) {
  const wrapper = screen.getByLabelText(label).closest<HTMLElement>(".quantity-auto-field");
  if (!wrapper) throw new Error(`缺少字段 ${label}`);
  return within(wrapper);
}

it("distinguishes matching, missing sources and manual values and exposes restore only for a differing current source", () => {
  const editor = editorFixture();
  const view = render(form(editor));
  expect(screen.getByRole("textbox", { name: "项目名称" })).toHaveAttribute("placeholder", "待匹配");
  expect(sourceField("项目名称").queryByText("待匹配")).not.toBeInTheDocument();
  editor.draft = { ...editor.draft, project: "人工项目" };
  view.rerender(form(editor));
  expect(sourceField("项目名称").getByText("手动填写")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "恢复项目名称来源值" })).not.toBeInTheDocument();

  editor.draft = { ...editor.draft, iacuc: "Z1", pi: "甲；乙", owner: "", funding: "" };
  editor.iacucMatch = { iacuc: "Z1", project: "来源项目", pi: "甲、乙", owner: "", funding: "" };
  view.rerender(form(editor));
  expect(sourceField("项目名称").getByText("已手动调整")).toBeInTheDocument();
  expect(sourceField("项目负责人").getByText("自动带入")).toBeInTheDocument();
  expect(sourceField("支撑经费").getByText("来源未提供")).toBeInTheDocument();
  const restore = screen.getByRole("button", { name: "恢复项目名称来源值" });
  expect(restore).toHaveAttribute("type", "button");
  expect(restore.closest("label")).toBeNull();
  fireEvent.click(restore);
  expect(editor.restoreSourceField).toHaveBeenCalledExactlyOnceWith("project");
  expect(editor.requestSave).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "恢复项目负责人来源值" })).not.toBeInTheDocument();

  editor.draft = { ...editor.draft, iacuc: "Z2" };
  view.rerender(form(editor));
  expect(sourceField("项目名称").getByText("手动填写")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "恢复项目名称来源值" })).not.toBeInTheDocument();
});

it("groups basic fields in reading order and distinguishes the room administrator empty states", () => {
  const editor = editorFixture();
  const view = render(form(editor));
  const registrar = screen.getByRole("textbox", { name: "登记人员" });
  const room = screen.getByRole("combobox", { name: "房间号" });
  const roomManager = screen.getByRole("textbox", { name: "房间管理员" });
  expect(registrar.compareDocumentPosition(room)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(registrar).toBeDisabled();
  expect(roomManager).toBeDisabled();
  expect(roomManager).toHaveAttribute("placeholder", "请先选择房间");
  editor.draft = { ...editor.draft, roomId: "room" };
  editor.selectedRoom = { id: "room", name: "未配置管理员的房间" };
  view.rerender(form(editor));
  expect(roomManager).toHaveAttribute("placeholder", "该房间未配置管理员");
});

it("associates root errors, focuses the first field and keeps browser constraints enabled", () => {
  const editor = editorFixture();
  editor.draft = { ...editor.draft, month: "" };
  editor.validationIssues = [
    { field: "month", message: "请选择月份" },
    { field: "roomId", message: "请选择房间" },
    { field: "iacuc", message: "请填写 IACUC 编号" },
    { field: "paperAttachment", message: "请上传纸质数量统计表。" },
  ];
  const { container } = render(form(editor));
  const element = container.querySelector("form")!;
  expect(element.noValidate).toBe(false);
  for (const label of ["月份", "房间号", "IACUC 编号"]) {
    const input = screen.getByLabelText(label);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)).toBeInTheDocument();
  }
  const month = screen.getByLabelText("月份");
  const picker = month.closest<HTMLElement>(".ant-picker")!;
  const scrollIntoView = vi.fn();
  picker.scrollIntoView = scrollIntoView;
  focusQuantityValidationIssue(element, editor.validationIssues[0]);
  expect(month).toHaveFocus();
  expect(scrollIntoView).toHaveBeenCalledOnce();
  const upload = screen.getByRole("group", { name: "纸质数量统计表（必传）" });
  expect(screen.getByText("必传", { exact: true })).toBeVisible();
  expect(upload).toHaveAccessibleDescription("请上传纸质数量统计表。");
  expect(upload.querySelector('input[type="file"]')).toHaveAttribute("aria-invalid", "true");
  upload.scrollIntoView = vi.fn();
  focusQuantityValidationIssue(element, editor.validationIssues[3]);
  expect(within(upload).getByRole("button")).toHaveFocus();
  const iacuc = screen.getByLabelText("IACUC 编号");
  expect(iacuc).toBeRequired();
  fireEvent.invalid(iacuc);
  expect(editor.validateEditor).toHaveBeenCalledWith(element, false);
  expect(editor.requestSave).not.toHaveBeenCalled();
});

it("collects a mixed PDF and image selection in order for the regular save action", async () => {
  const editor = editorFixture();
  const { container } = render(form(editor));
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input).toHaveAttribute("multiple");
  const first = new File(["pdf"], "首页.pdf", { type: "application/pdf" });
  const second = new File(["png"], "续页.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [first, second] } });
  await waitFor(() => expect(editor.setPaperFiles).toHaveBeenCalledExactlyOnceWith([first, second]));
  expect(editor.requestSave).not.toHaveBeenCalled();
});
