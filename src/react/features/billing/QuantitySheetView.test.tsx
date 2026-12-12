import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { QuantitySheet } from "../../api/contracts";
import { QuantitySheetView } from "./QuantitySheetView";
import type { QuantitySaveReceipt } from "./quantitySheetEditorModel";

vi.mock("../../hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => vi.fn().mockResolvedValue(true) }));

const api = vi.hoisted(() => ({
  detail: {
    data: undefined as { item: QuantitySheet } | undefined,
    error: null as Error | null,
    isError: false,
    isPending: false,
    refetch: vi.fn(),
  },
  editingDialog: false,
  lastSaved: null as QuantitySaveReceipt | null,
  metadataError: false,
  metadataHasData: true,
  metadataReady: true,
  retryMetadata: vi.fn(),
  editorRequested: vi.fn(),
  loadForEdit: vi.fn(),
  closeEditor: vi.fn(),
}));

vi.mock("../../api/quantitySheets", () => ({
  useQuantitySheetDetail: () => api.detail,
}));

vi.mock("./hooks/useQuantitySheetEditor", () => ({
  useQuantitySheetEditor: (_user: unknown, _mode: unknown, requested: boolean) => {
    api.editorRequested(requested);
    return {
      animalDetails: false,
      confirmSave: null,
      draft: { id: "draft", iacuc: "", month: "2026-10" },
      editingDialog: api.editingDialog,
      lastSaved: api.lastSaved,
      editorRows: [],
      initialLoading: false,
      metadataLoading: false,
      metadataError: api.metadataError,
      metadataHasData: api.metadataHasData,
      metadataReady: api.metadataReady,
      retryMetadata: api.retryMetadata,
      loadForEdit: api.loadForEdit,
      closeEditor: api.closeEditor,
      persistSheet: vi.fn(),
      save: { isPending: false },
      selectedRoom: undefined,
      setConfirmSave: vi.fn(),
      setField: vi.fn(),
      startNew: vi.fn(),
      unit: "cage_day",
    };
  },
}));

vi.mock("./components/SavedQuantitySheets", () => ({
  SavedQuantitySheets: ({ onEdit }: { onEdit: (id: string) => void }) => (
    <button type="button" onClick={() => onEdit("sheet-1")}>
      编辑第一条
    </button>
  ),
}));

vi.mock("./components/QuantitySheetEditorForm", () => ({
  QuantitySheetEditorForm: () => <div>数量编辑器</div>,
}));

vi.mock("./components/QuantitySheetModals", () => ({ ConfirmSave: () => null }));

vi.mock("../../components/WorkspaceUi", () => ({
  AsyncActionButton: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
  ModalShell: ({ children }: { children: ReactNode }) => <section role="dialog">{children}</section>,
  PageSkeleton: ({ label }: { label: string }) => <p>{label}加载中</p>,
  PageState: ({ title, retry }: { title: string; retry?: () => void }) => (
    <div>
      <p>{title}</p>
      {retry ? (
        <button type="button" onClick={retry}>
          重试
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("../../components/ui", () => ({
  ActionButton: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  CommandBar: () => null,
  ModalPresence: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const user = {
  id: "admin",
  username: "admin",
  displayName: "登记人员",
  phone: "",
  role: "admin" as const,
  roomIds: [],
  active: true,
  updatedAt: "2026-10-01",
};
const sheet = { id: "sheet-1", month: "2026-09", iacuc: "Z2026001" } as QuantitySheet;

describe("QuantitySheetView saved editor", () => {
  beforeEach(() => {
    api.detail = { data: undefined, error: null, isError: false, isPending: true, refetch: vi.fn() };
    api.editingDialog = false;
    api.lastSaved = null;
    api.metadataError = false;
    api.metadataHasData = true;
    api.metadataReady = true;
    api.retryMetadata.mockReset();
    api.editorRequested.mockReset();
    api.loadForEdit.mockReset().mockImplementation(() => {
      api.editingDialog = true;
    });
    api.closeEditor.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the receipt on entry without turning the saved list into a success banner", () => {
    api.lastSaved = {
      id: "saved-id",
      iacuc: "Z2025034",
      month: "2026-11",
      roomName: "8101",
      savedAt: "2026-11-04T08:30:00.000Z",
    };
    const view = render(<QuantitySheetView user={user} mode="entry" />);
    const receipt = screen.getByRole("status", { name: "上次成功保存的数量统计表" });
    expect(receipt).toHaveTextContent("Z2025034");
    expect(receipt).toHaveTextContent("2026-11");
    expect(receipt).toHaveTextContent("房间 8101");
    expect(receipt.querySelector("time")).toHaveAttribute("dateTime", api.lastSaved.savedAt);
    view.rerender(<QuantitySheetView user={user} mode="saved" />);
    expect(screen.queryByRole("status", { name: "上次成功保存的数量统计表" })).not.toBeInTheDocument();
  });

  it("opens the edit dialog immediately and ignores a result that arrives after close", () => {
    const view = render(<QuantitySheetView user={user} mode="saved" />);
    fireEvent.click(screen.getByRole("button", { name: "编辑第一条" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("编辑数量统计表");
    expect(screen.getByText("编辑数量统计表加载中")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    api.detail = { ...api.detail, data: { item: sheet }, isPending: false };
    view.rerender(<QuantitySheetView user={user} mode="saved" />);
    expect(api.loadForEdit).not.toHaveBeenCalled();
  });

  it("rejects a stale edit shortcut when fresh detail reports the settlement lock", () => {
    const view = render(<QuantitySheetView user={user} mode="saved" />);
    fireEvent.click(screen.getByRole("button", { name: "编辑第一条" }));
    api.detail = { ...api.detail, data: { item: { ...sheet, lockedForSettlement: true } }, isPending: false };
    view.rerender(<QuantitySheetView user={user} mode="saved" />);
    expect(screen.getByRole("dialog")).toHaveTextContent("数量统计表已锁定");
    expect(api.loadForEdit).not.toHaveBeenCalled();
  });

  it("keeps the dialog open for detail failure and retries before entering the existing editor", () => {
    const view = render(<QuantitySheetView user={user} mode="saved" />);
    fireEvent.click(screen.getByRole("button", { name: "编辑第一条" }));
    api.detail = { ...api.detail, error: new Error("读取失败"), isError: true, isPending: false };
    view.rerender(<QuantitySheetView user={user} mode="saved" />);
    expect(screen.getByText("数量统计表加载失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(api.detail.refetch).toHaveBeenCalledOnce();

    api.detail = { ...api.detail, data: { item: sheet }, error: null, isError: false };
    act(() => view.rerender(<QuantitySheetView user={user} mode="saved" />));
    expect(api.loadForEdit).toHaveBeenCalledWith(sheet);
    expect(screen.getByText("数量编辑器")).toBeInTheDocument();
  });

  it("starts metadata with edit and keeps its failure inside the dialog for retry", () => {
    api.metadataError = true;
    api.metadataHasData = false;
    api.metadataReady = false;
    const view = render(<QuantitySheetView user={user} mode="saved" />);
    expect(api.editorRequested).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "编辑第一条" }));
    expect(api.editorRequested).toHaveBeenLastCalledWith(true);
    api.detail = { ...api.detail, data: { item: sheet }, isPending: false };
    act(() => view.rerender(<QuantitySheetView user={user} mode="saved" />));
    expect(screen.getByRole("dialog")).toHaveTextContent("房间或负责人配置加载失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(api.retryMetadata).toHaveBeenCalledOnce();
    expect(screen.queryByText("数量编辑器")).not.toBeInTheDocument();
  });
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));
