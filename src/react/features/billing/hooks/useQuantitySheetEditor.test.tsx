import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { FormEvent, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { QuantitySheet, QuantitySheetWritePayload, SessionUser } from "../../../api/contracts";
import { WorkspaceMemory } from "../../../state/workspaceMemory";
import { createQuantityRow, normalizeQuantitySheet } from "../../../../domain/quantitySheets";
import { useQuantitySheetEditor } from "./useQuantitySheetEditor";
import { queryKeys } from "../../../api/queryKeys";

const user: SessionUser = {
  id: "admin",
  username: "admin",
  displayName: "登记人员",
  phone: "",
  role: "admin",
  roomIds: [],
  active: true,
  updatedAt: "2026-10-01",
};
const rooms = [
  { id: "mouse", name: "小鼠房", roomManager: "房间管理员", defaultBillingItem: "mouse_standard" },
  { id: "rabbit", name: "兔房", roomManager: "兔房管理员", defaultBillingItem: "rabbit" },
];
const savedPaperAttachment = { sheetId: "existing-sheet", fileName: "之前的纸质附件.pdf" };
function savedSheet() {
  return {
    ...normalizeQuantitySheet({
      id: "existing-sheet",
      month: "2026-09",
      iacuc: "Z1",
      pi: "PI",
      roomId: "mouse",
      roomName: "小鼠房",
      manager: "原登记人员",
      updatedAt: "original-version",
      pageCount: 2,
      rows: [{ ...createQuantityRow("2026-09", true), cageCount: 2 }],
    }),
    paperAttachment: savedPaperAttachment,
  };
}
const submitEvent = () => ({ preventDefault: vi.fn() }) as unknown as FormEvent;

describe("quantity editor draft lifecycle", () => {
  let client: QueryClient;
  let saveResponse: (sheet: QuantitySheet) => Response | Promise<Response>;
  let lookupResponse: (() => Promise<Response>) | undefined;
  let openingResponse: (search: URLSearchParams, signal?: AbortSignal | null) => Response | Promise<Response>;
  let writes: Array<{
    url: string;
    method: string;
    body: QuantitySheetWritePayload;
    paperFiles?: FormDataEntryValue[];
  }>;
  let memory: Map<string, unknown>;
  let availableRooms: Array<(typeof rooms)[number] & { facility?: string }>;
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <WorkspaceMemory.Provider value={memory}>{children}</WorkspaceMemory.Provider>
      </QueryClientProvider>
    );
  }
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    memory = new Map();
    availableRooms = [...rooms];
    writes = [];
    lookupResponse = undefined;
    openingResponse = () => Response.json({ item: null });
    saveResponse = (sheet) => Response.json({ item: { ...sheet, updatedAt: "server-version" } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" || init?.method === "PUT") {
        const multipart = init.body instanceof FormData ? init.body : undefined;
        const body = JSON.parse(String(multipart ? multipart.get("payload") : init.body));
        writes.push({ url, method: init.method, body, paperFiles: multipart?.getAll("file") });
        return saveResponse(body.sheet);
      }
      if (url === "/api/quantity-sheet-rooms") return Response.json({ items: availableRooms });
      if (url === "/api/principal-identities") return Response.json({ items: [{ pi: "PI", freeCageAllowance: 10 }] });
      if (url.includes("/pi-history?")) return Response.json({ item: null });
      if (url.startsWith("/api/quantity-sheets/opening-balance?")) {
        return openingResponse(new URL(url, "http://localhost").searchParams, init?.signal);
      }
      if (url.includes("/iacuc-index?")) return lookupResponse ? lookupResponse() : Response.json({ items: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
  });
  afterEach(() => {
    cleanup();
    client.clear();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("keeps explicit animal display choices across fresh drafts, saves and reloads, never room defaults", async () => {
    availableRooms.push({ ...rooms[0], id: "zj", name: "8105", facility: "zhujiang" });
    const first = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    const { result } = first;
    expect(result.current.animalGuide).toBeUndefined();
    await waitFor(() => expect(result.current.animalGuide).toBeDefined());
    act(() => result.current.chooseRoom("zj"));
    expect(result.current.animalDetails).toBe(true);
    act(() => result.current.startNew());
    expect(result.current.animalDetails).toBe(false);
    act(() => result.current.setField("animalDetailEnabled", true));
    act(() => result.current.startNew());
    expect(result.current.animalDetails).toBe(true);
    act(() => result.current.chooseRoom("mouse"));
    expect(result.current.animalDetails).toBe(true);
    act(() => result.current.setField("iacuc", "Z1"));
    act(() => result.current.requestSave(submitEvent()));
    await act(async () => result.current.persistSheet());
    expect(writes[0].body.sheet.animalDetailEnabled).toBe(true);
    expect(result.current.draft.roomId).toBe("");
    expect(result.current.animalDetails).toBe(true);
    first.unmount();
    memory.clear();
    const restored = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(restored.result.current.metadataReady).toBe(true));
    expect(restored.result.current.animalDetails).toBe(true);
    expect(restored.result.current.animalGuide).toBeUndefined();
    act(() => restored.result.current.setField("animalDetailEnabled", false));
    expect(restored.result.current.animalGuide).toBeUndefined();
    act(() => restored.result.current.chooseRoom("rabbit"));
    expect(restored.result.current.animalDetails).toBe(true);
    act(() => restored.result.current.chooseRoom("zj"));
    expect(restored.result.current.animalDetails).toBe(false);
    restored.unmount();
    const saved = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(saved.result.current.metadataReady).toBe(true));
    act(() => saved.result.current.loadForEdit(savedSheet()));
    expect(saved.result.current.animalGuide).toBeUndefined();
    act(() => saved.result.current.setField("animalDetailEnabled", true));
    saved.unmount();
    memory.clear();
    const returned = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(returned.result.current.animalGuide).toBeDefined());
    act(() => returned.result.current.chooseRoom("zj"));
    expect(returned.result.current.animalDetails).toBe(false);
  });

  it("keeps weekly dismissal account-specific through toggles until Beijing Monday across New Year", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-31T08:00:00Z"));
    const enter = async (id = user.id) => {
      const view = renderHook(() => useQuantitySheetEditor({ ...user, id }, "entry"), { wrapper });
      await waitFor(() => expect(view.result.current.metadataReady).toBe(true));
      return view;
    };
    const first = await enter();
    act(() => first.result.current.animalGuide!.mute());
    act(() => first.result.current.setField("animalDetailEnabled", true));
    const other = await enter("other");
    expect(other.result.current.animalDetails).toBe(false);
    expect(other.result.current.animalGuide).toBeDefined();
    other.unmount();
    act(() => first.result.current.setField("animalDetailEnabled", false));
    first.unmount();
    memory.clear();
    now.mockReturnValue(Date.parse("2027-01-03T15:59:59Z"));
    const sunday = await enter();
    expect(sunday.result.current.animalGuide).toBeUndefined();
    sunday.unmount();
    now.mockReturnValue(Date.parse("2027-01-03T16:00:00Z"));
    const monday = await enter();
    expect(monday.result.current.animalGuide).toBeDefined();
    expect(writes).toHaveLength(0);
  });

  it("falls back to the workspace when storage is denied and ignores rejected switches", async () => {
    const deny = () => {
      throw new Error("Storage disabled");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(deny);
    const first = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(first.result.current.animalGuide).toBeDefined());
    const row = { ...createQuantityRow("2026-09", true), addedCount: 2 };
    first.result.current.rowRefs.current = [{ getRow: () => row, setCalculated: vi.fn() }];
    act(() => first.result.current.setField("animalDetailEnabled", true));
    expect(first.result.current.notice).toContain("已有按笼登记的增减");
    act(() => first.result.current.startNew());
    expect(first.result.current.animalDetails).toBe(false);
    first.result.current.rowRefs.current = [];
    act(() => first.result.current.setField("animalDetailEnabled", true));
    first.unmount();
    const next = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    expect(next.result.current.animalDetails).toBe(true);
  });

  it("does not request editor metadata on the saved list until an edit starts", async () => {
    const { result, rerender } = renderHook(({ editing }) => useQuantitySheetEditor(user, "saved", editing), {
      wrapper,
      initialProps: { editing: false },
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/quantity-sheet-rooms")).toBe(
      false,
    );
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/principal-identities")).toBe(
      false,
    );
    rerender({ editing: true });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/quantity-sheet-rooms")).toBe(
      true,
    );
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/principal-identities")).toBe(
      true,
    );
  });

  it("requests a fresh opening balance for historical IACUC and ignores the result from a prior draft scope", async () => {
    const initialItem = { date: "2026-09-26", animalCount: 8, cageCount: 2 };
    const nextItem = { date: "2026-09-29", animalCount: 5, cageCount: null };
    let finishMouse!: (value: Response) => void;
    let previousSignal: AbortSignal | null | undefined;
    const requests: Record<string, string>[] = [];
    openingResponse = (search, signal) => {
      requests.push(Object.fromEntries(search));
      if (search.get("roomId") === "mouse") {
        previousSignal = signal;
        return new Promise((resolve) => {
          finishMouse = resolve;
        });
      }
      return Response.json({ item: nextItem });
    };
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => {
      result.current.setField("month", "2026-16");
      result.current.setField("iacuc", " historical-only ");
      result.current.chooseRoom("mouse");
    });
    expect(requests).toHaveLength(0);
    act(() => result.current.setField("month", "2026-10"));
    await waitFor(() => expect(requests).toEqual([{ month: "2026-10", iacuc: "HISTORICAL-ONLY", roomId: "mouse" }]));
    expect(result.current.iacucMatch).toBeUndefined();
    act(() => result.current.chooseRoom("rabbit"));
    await waitFor(() => expect(result.current.openingBalance).toEqual(nextItem));
    expect(previousSignal?.aborted).toBe(true);
    await act(() => {
      finishMouse(Response.json({ item: initialItem }));
      return Promise.resolve();
    });
    expect(result.current.openingBalance).toEqual(nextItem);
    expect(result.current.draft.initialAnimalCount).toBe(0);
    expect(result.current.draft.rows[0].animalCount).toBeNull();
    expect(writes).toHaveLength(0);

    act(() => result.current.setField("iacuc", "another"));
    expect(result.current.openingBalance).toBeUndefined();
    expect(requests).toHaveLength(2);
    act(() => result.current.startNew());
    expect(result.current.openingBalance).toBeUndefined();
    act(() => result.current.loadForEdit(savedSheet()));
    expect(result.current.openingBalance).toBeUndefined();
    expect(requests).toHaveLength(2);
  });

  it("restores only the saved opening animals when enabling details in the original scope", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    const sheet = savedSheet();
    const reference = { date: "2026-08-31", animalCount: 0 };
    act(() => result.current.loadForEdit({ ...sheet, openingAnimalReference: reference }));
    expect(result.current.openingBalance).toBeUndefined();
    act(() => result.current.setField("animalDetailEnabled", true));
    expect(result.current.openingBalance).toEqual({ ...reference, cageCount: null });
    act(() => result.current.setField("iacuc", "Z2"));
    expect(result.current.openingBalance).toBeUndefined();
    act(() => result.current.setField("iacuc", "Z1"));
    act(() => result.current.setField("month", "2026-10"));
    expect(result.current.openingBalance).toBeUndefined();
    act(() => result.current.setField("month", "2026-09"));
    act(() => result.current.chooseRoom("rabbit"));
    expect(result.current.openingBalance).toBeUndefined();
    act(() => result.current.loadForEdit(sheet));
    act(() => result.current.setField("animalDetailEnabled", true));
    expect(result.current.openingBalance).toBeUndefined();
    expect(result.current.editorRows[0]).toMatchObject({ animalCount: null, cageCount: 2 });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url).includes("opening-balance"))).toBe(false);
  });

  it("prevents treating saved cage movements as animal movements when editing", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    const sheet = savedSheet();
    sheet.rows[0].addedCount = 2;
    act(() => result.current.loadForEdit(sheet));
    result.current.rowRefs.current = [{ getRow: () => sheet.rows[0], setCalculated: vi.fn() }];
    act(() => result.current.setField("animalDetailEnabled", true));
    expect(result.current.animalDetails).toBe(false);
    expect(result.current.notice).toContain("已有按笼登记的增减");
  });

  it("blocks saving after metadata failure and keeps the draft through retry", async () => {
    let failing = true;
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = String(input);
      if (url === "/api/quantity-sheet-rooms") return Promise.resolve(Response.json({ items: rooms }));
      if (url === "/api/principal-identities")
        return Promise.resolve(
          failing ? Response.json({ error: "配置不可用" }, { status: 503 }) : Response.json({ items: [] }),
        );
      if (url.includes("/iacuc-index?")) return Promise.resolve(Response.json({ items: [] }));
      throw new Error(`Unexpected request: ${url}`);
    });
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataError).toBe(true));
    act(() => result.current.setField("funding", "未保存草稿"));
    act(() => result.current.requestSave(submitEvent()));
    expect(result.current.confirmSave).toBeNull();
    expect(result.current.notice).toContain("尚未就绪");
    expect(writes).toHaveLength(0);
    failing = false;
    act(() => result.current.retryMetadata());
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    expect(result.current.draft.funding).toBe("未保存草稿");
  });

  it("saves live editor rows with the original version and opens a fresh draft only after success", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(result.current.rooms).toHaveLength(2));
    act(() => result.current.loadForEdit(savedSheet()));
    const liveRow = { ...result.current.draft.rows[0], cageCount: 8 };
    result.current.rowRefs.current = Array.from({ length: 62 }, (_, index) => ({
      getRow: () => (index === 0 ? liveRow : createQuantityRow("2026-09")),
      setCalculated: vi.fn(),
    }));
    act(() => result.current.requestSave(submitEvent()));
    expect(result.current.confirmSave?.sheet.rows[0].cageCount).toBe(8);
    expect(result.current.confirmSave?.sheet.pageCount).toBe(2);
    await act(async () => result.current.persistSheet());
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      url: "/api/quantity-sheets/existing-sheet",
      method: "PUT",
      body: {
        expectedUpdatedAt: "original-version",
        sheet: { manager: user.displayName, roomManager: "房间管理员" },
      },
    });
    expect(writes[0].paperFiles).toBeUndefined();
    expect(result.current.draft.id).not.toBe("existing-sheet");
    expect(result.current.draft.month).toBe("2026-09");
    expect(result.current.draft.iacuc).toBe("");
    expect(result.current.editorRows).toHaveLength(31);
    expect(result.current.editingDialog).toBe(false);
    expect(result.current.notice).toBe("");
    expect(result.current.lastSaved).toBeNull();
    expect(operationFeedback.success).toHaveBeenCalledWith("数量统计表已保存", expect.any(String));
  });

  it("coalesces row notifications into one live balance pass and saves before the next frame", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => frames.delete(id));
    const flushFrame = () => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => pending.forEach((callback) => callback(0)));
    };
    const { result, unmount } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => result.current.loadForEdit(savedSheet()));
    const live = [
      { ...createQuantityRow("2026-09", true), addedCount: 4, addedType: "购入", cageCount: 2 },
      { ...createQuantityRow("2026-09"), date: "2026-09-02", addedCount: 2, addedType: "购入" },
    ];
    const handles = live.map((_, index) => ({ getRow: vi.fn(() => live[index]), setCalculated: vi.fn() }));
    result.current.rowRefs.current = handles;
    act(() => {
      for (let index = 0; index < 62; index += 1) result.current.recalculate();
    });
    expect(frames.size).toBe(1);
    expect(handles[0].getRow).not.toHaveBeenCalled();
    flushFrame();
    handles.forEach((handle) => expect(handle.getRow).toHaveBeenCalledOnce());
    // The saved sheet records cage movements. No animal count is inferred.
    expect(handles[0].setCalculated).toHaveBeenLastCalledWith(0, 2);
    expect(handles[1].setCalculated).toHaveBeenLastCalledWith(0, 4);

    // Saving reads the local row handles synchronously, not a deferred calculated snapshot.
    live[0] = { ...live[0], cageCount: 9 };
    act(() => {
      result.current.recalculate();
      result.current.requestSave(submitEvent());
    });
    expect(result.current.confirmSave?.sheet.rows[0].cageCount).toBe(9);
    expect(frames.size).toBe(1);
    const calls = handles[0].setCalculated.mock.calls.length;
    unmount();
    flushFrame();
    expect(frames.size).toBe(0);
    expect(handles[0].setCalculated).toHaveBeenCalledTimes(calls);
  });

  it("replaces queued balances when rows, month and billing units change", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => frames.delete(id));
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    const removed = { getRow: vi.fn(() => createQuantityRow("2026-09")), setCalculated: vi.fn() };
    result.current.rowRefs.current = [removed];
    act(() => result.current.recalculate());
    const row = { ...createQuantityRow("2026-10", true), addedCount: 5 };
    const current = { getRow: vi.fn(() => row), setCalculated: vi.fn() };
    act(() => {
      result.current.rowRefs.current = [current, null];
      result.current.setField("month", "2026-10");
      result.current.setEditorRows([row]);
      result.current.chooseRoom("rabbit");
    });
    expect(frames.size).toBe(1);
    const pending = [...frames.values()];
    frames.clear();
    act(() => pending.forEach((callback) => callback(0)));
    expect(removed.getRow).not.toHaveBeenCalled();
    expect(current.getRow).toHaveBeenCalledOnce();
    expect(current.setCalculated).toHaveBeenCalledExactlyOnceWith(5, 0);
    expect(result.current.draft.month).toBe("2026-10");
  });

  it("keeps the last confirmed entry receipt through new drafts, errors and same-account navigation", async () => {
    const first = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(first.result.current.metadataReady).toBe(true));
    expect(first.result.current.lastSaved).toBeNull();
    act(() => first.result.current.loadForEdit(savedSheet()));
    act(() => first.result.current.requestSave(submitEvent()));
    saveResponse = (sheet) => Response.json({ item: { ...sheet, id: "confirmed-id", roomName: "服务端房间" } });
    await act(async () => first.result.current.persistSheet());
    const receipt = first.result.current.lastSaved;
    expect(receipt).toMatchObject({
      id: "confirmed-id",
      iacuc: "Z1",
      month: "2026-09",
      roomName: "服务端房间",
      savedAt: expect.any(String),
    });
    expect(first.result.current.draft.iacuc).toBe("");

    act(() => first.result.current.setField("iacuc", "NEXT"));
    act(() => first.result.current.startNew());
    expect(first.result.current.lastSaved).toEqual(receipt);
    act(() => first.result.current.loadForEdit({ ...savedSheet(), iacuc: "Z2" }));
    act(() => first.result.current.requestSave(submitEvent()));
    saveResponse = () => Response.json({ error: "保存暂时失败" }, { status: 503 });
    await act(async () => first.result.current.persistSheet());
    expect(first.result.current.notice).toContain("保存暂时失败");
    expect(first.result.current.lastSaved).toEqual(receipt);

    first.unmount();
    const returned = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    expect(returned.result.current.lastSaved).toEqual(receipt);
    await waitFor(() => expect(returned.result.current.metadataReady).toBe(true));
    act(() => returned.result.current.loadForEdit({ ...savedSheet(), iacuc: "Z2" }));
    act(() => returned.result.current.requestSave(submitEvent()));
    saveResponse = (sheet) => Response.json({ item: sheet });
    await act(async () => returned.result.current.persistSheet());
    expect(returned.result.current.lastSaved?.iacuc).toBe("Z2");

    returned.unmount();
    memory = new Map();
    const nextSession = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    expect(nextSession.result.current.lastSaved).toBeNull();
  });

  it.each([200, 409])("ignores an old save response (%s) after its confirmation is replaced", async (status) => {
    let finish!: (response: Response) => void;
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => result.current.loadForEdit(savedSheet()));
    act(() => result.current.requestSave(submitEvent()));
    saveResponse = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    operationFeedback.success.mockClear();
    let saving: Promise<void>;
    await act(async () => {
      saving = result.current.persistSheet();
      await Promise.resolve();
    });
    await waitFor(() => expect(writes).toHaveLength(1));
    act(() => result.current.setConfirmSave(null));
    act(() => result.current.setField("funding", "后续草稿"));
    act(() => result.current.requestSave(submitEvent()));
    const second = result.current.confirmSave;
    await act(async () => {
      finish(Response.json(status === 200 ? { item: savedSheet() } : { error: "旧请求冲突" }, { status }));
      await saving;
    });
    expect(result.current.confirmSave).toBe(second);
    expect(result.current.draft.funding).toBe("后续草稿");
    expect(result.current.notice).not.toContain("旧请求冲突");
    expect(operationFeedback.success).not.toHaveBeenCalled();
    expect(result.current.lastSaved).toBeNull();
  });

  it("retains the draft and row edits on a conflict without retrying the write", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(result.current.rooms).toHaveLength(2));
    act(() => result.current.loadForEdit(savedSheet()));
    act(() => result.current.setField("funding", "刚修改的支撑经费"));
    const liveRow = { ...result.current.draft.rows[0], cageCount: 9 };
    result.current.rowRefs.current = [{ getRow: () => liveRow, setCalculated: vi.fn() }];
    act(() => result.current.requestSave(submitEvent()));
    saveResponse = () => Response.json({ error: "记录已修改，请刷新后重新编辑" }, { status: 409 });
    await act(async () => result.current.persistSheet());
    expect(writes).toHaveLength(1);
    expect(result.current.draft).toMatchObject({
      id: "existing-sheet",
      funding: "刚修改的支撑经费",
      updatedAt: "original-version",
    });
    expect(result.current.rowRefs.current[0]?.getRow().cageCount).toBe(9);
    expect(result.current.editingDialog).toBe(true);
    expect(result.current.confirmSave).toBeNull();
    expect(result.current.noticeKind).toBe("error");
  });

  it("submits the confirmed file order and keeps files available after a failed save", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    const files = [new File(["PDF"], "第一页.pdf"), new File(["HEIC"], "第二页.heic", { type: "image/heic" })];
    act(() => result.current.loadForEdit(savedSheet()));
    expect(result.current.savedPaperAttachment).toEqual(savedPaperAttachment);
    const row = result.current.draft.rows[0];
    result.current.rowRefs.current = [{ getRow: () => row, setCalculated: vi.fn() }];
    act(() => result.current.setPaperFiles(files));
    act(() => result.current.requestSave(submitEvent()));
    saveResponse = () => Response.json({ error: "附件处理失败" }, { status: 400 });
    await act(async () => result.current.persistSheet());
    expect(writes[0]).toMatchObject({
      method: "PUT",
      body: { expectedUpdatedAt: "original-version" },
      paperFiles: [{ name: "第一页.pdf" }, { name: "第二页.heic" }],
    });
    expect(result.current.notice).toBe("附件处理失败");
    expect(result.current.paperFiles).toEqual(files);
    expect(result.current.savedPaperAttachment).toEqual(savedPaperAttachment);

    act(() => result.current.requestSave(submitEvent()));
    saveResponse = (sheet) =>
      Response.json({ item: { ...sheet, paperAttachment: savedPaperAttachment, updatedAt: "server-version" } });
    await act(async () => result.current.persistSheet());
    expect(writes[1].paperFiles).toEqual(writes[0].paperFiles);
    expect(result.current.paperFiles).toEqual([]);
    expect(result.current.savedPaperAttachment).toBeUndefined();
  });

  it.each(["entry", "saved"] as const)("allows a %s save without a paper attachment", async (mode) => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, mode, mode === "saved"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => {
      if (mode === "saved") result.current.loadForEdit({ ...savedSheet(), paperAttachment: null });
      else {
        result.current.chooseRoom("mouse");
        result.current.setField("iacuc", "Z1");
      }
      result.current.setField("funding", "未保存草稿");
    });
    if (mode === "entry") {
      act(() => result.current.setPaperFiles([new File(["PDF"], "草稿.pdf")]));
      act(() => result.current.setPaperFiles([]));
    }
    act(() => result.current.requestSave(submitEvent()));
    expect(result.current.validationIssues).toEqual([]);
    expect(result.current.confirmSave?.paperFiles).toEqual([]);
    expect(writes).toHaveLength(0);
    await act(async () => result.current.persistSheet());
    expect(writes[0]).toMatchObject({
      method: mode === "entry" ? "POST" : "PUT",
      body: { sheet: { funding: "未保存草稿" } },
    });
    expect(writes[0].body).not.toHaveProperty("requirePaperAttachment");
    expect(writes[0].paperFiles).toBeUndefined();
  });

  it("keeps custom segments while applying the existing exemption and room-unit rules", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.initialLoading).toBe(false));
    act(() => result.current.loadForEdit(savedSheet()));
    act(() => {
      result.current.setFreeCageEnabled(true);
      result.current.setTierPriorityEnabled(true);
      result.current.addCustomBillingSegment();
    });
    const segments = result.current.draft.customBillingSegments;
    act(() => result.current.setFullExemption(true));
    expect(result.current.draft).toMatchObject({
      fullExemption: true,
      preferredFreeCages: null,
      freeCagePriority: null,
      tierCagePriority: null,
    });
    expect(result.current.draft.customBillingSegments).toEqual(segments);
    act(() => result.current.chooseRoom("rabbit"));
    expect(result.current.unit).toBe("animal_day");
    expect(result.current.animalDetails).toBe(true);
    expect(result.current.draft.roomManager).toBe("兔房管理员");
    expect(result.current.draft.customBillingSegments).toEqual(segments);
  });

  it("preserves manually edited people for the same IACUC and fills again for a new code or draft", async () => {
    lookupResponse = () =>
      Promise.resolve(
        Response.json({
          items: [
            { iacuc: "Z1", pi: "原PI", owner: "原负责人" },
            { iacuc: "Z2", pi: "新PI", owner: "新负责人" },
          ],
        }),
      );
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    act(() => result.current.setField("iacuc", "Z1"));
    await act(async () => result.current.iacucLookup.apply("Z1"));
    expect(result.current.draft).toMatchObject({ pi: "原PI", owner: "原负责人" });
    act(() => {
      result.current.setField("pi", "陈晓卿；李壮");
      result.current.setField("owner", "人工负责人");
    });
    act(() => result.current.setField("iacuc", " z1 "));
    await act(async () => result.current.iacucLookup.apply(" z1 "));
    expect(result.current.draft).toMatchObject({ pi: "陈晓卿；李壮", owner: "人工负责人" });
    act(() => result.current.setField("iacuc", "Z2"));
    await act(async () => result.current.iacucLookup.apply("Z2"));
    expect(result.current.draft).toMatchObject({ pi: "新PI", owner: "新负责人" });
    act(() => result.current.startNew());
    act(() => result.current.setField("iacuc", "Z1"));
    await act(async () => result.current.iacucLookup.apply("Z1"));
    expect(result.current.draft).toMatchObject({ pi: "原PI", owner: "原负责人" });
  });

  it("restores one current source field and releases only its people edit protection", async () => {
    lookupResponse = () =>
      Promise.resolve(
        Response.json({ items: [{ iacuc: "Z1", pi: "来源PI", owner: "来源负责人", project: "来源项目" }] }),
      );
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    act(() => result.current.setField("iacuc", "Z1"));
    await act(async () => result.current.iacucLookup.apply("Z1"));
    // The fixture uses gcTime: 0; wait for the debounced search observer before
    // editing so its source stays available through the following renders.
    await waitFor(() =>
      expect(result.current.iacucLookup.options.find((item) => item.iacuc === "Z1")?.pi).toBe("来源PI"),
    );
    act(() => {
      result.current.setField("pi", "人工PI");
      result.current.setField("owner", "人工负责人");
      result.current.setField("funding", "没有来源的手填经费");
    });
    act(() => {
      result.current.restoreSourceField("pi");
      result.current.restoreSourceField("funding");
    });
    expect(result.current.draft).toMatchObject({ pi: "来源PI", owner: "人工负责人", funding: "没有来源的手填经费" });
    act(() => {
      client.setQueryData(queryKeys.iacucSearch("Z1", 20), {
        items: [{ iacuc: "Z1", pi: "更新PI", owner: "更新负责人" }],
      });
    });
    await waitFor(() => expect(result.current.iacucMatch?.pi).toBe("更新PI"));
    await act(async () => result.current.iacucLookup.apply("Z1"));
    expect(result.current.draft).toMatchObject({ pi: "更新PI", owner: "人工负责人" });
    act(() => result.current.setField("iacuc", "UNKNOWN"));
    act(() => result.current.restoreSourceField("pi"));
    expect(result.current.draft.pi).toBe("更新PI");
  });

  it("reports missing root fields from the current draft and clears each edited field", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => result.current.setField("month", ""));
    act(() => result.current.requestSave(submitEvent()));
    expect(result.current.validationIssues.map(({ field }) => field)).toEqual(["month", "roomId", "iacuc"]);
    expect(result.current.confirmSave).toBeNull();
    act(() => result.current.chooseRoom("mouse"));
    expect(result.current.validationIssues.map(({ field }) => field)).toEqual(["month", "iacuc"]);
    act(() => result.current.setField("month", "2026-09"));
    act(() => result.current.setField("iacuc", "Z1"));
    expect(result.current.validationIssues).toEqual([]);
  });

  it("sends row issues to live handles and expands their controls without persisting a display preference", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => result.current.loadForEdit(savedSheet()));
    const liveRow = { ...createQuantityRow("2026-09", true), addedCount: 2, removedCount: 1, removedType: "转出" };
    const setValidationIssues = vi.fn();
    result.current.rowRefs.current = [{ getRow: () => liveRow, setCalculated: vi.fn(), setValidationIssues }];
    act(() => result.current.requestSave(submitEvent()));
    expect(setValidationIssues).toHaveBeenLastCalledWith([
      expect.objectContaining({ field: "addedType", rowId: liveRow.id }),
      expect.objectContaining({ field: "transferOutToIacuc", rowId: liveRow.id }),
    ]);
    expect(result.current.validationIssues).toEqual([]);
    expect(result.current.validationRowsExpanded).toBe(true);
    expect(result.current.draft.animalDetailEnabled).toBe(false);
    expect(result.current.confirmSave).toBeNull();
  });

  it("identifies custom segment fields and keeps unrelated errors while an individual field is edited", async () => {
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.metadataReady).toBe(true));
    act(() => result.current.loadForEdit(savedSheet()));
    act(() => result.current.addCustomBillingSegment());
    const segmentId = result.current.draft.customBillingSegments[0].id;
    act(() =>
      result.current.updateCustomBillingSegment(segmentId, {
        startDate: "2026-08-01",
        quantity: null,
        unitPrice: null,
      }),
    );
    act(() => result.current.setOptionsExpanded(false));
    act(() => result.current.requestSave(submitEvent()));
    expect(result.current.optionsExpanded).toBe(true);
    expect(result.current.validationIssues).toEqual([
      expect.objectContaining({ segmentId, segmentField: "startDate" }),
      expect.objectContaining({ segmentId, segmentField: "quantity" }),
      expect.objectContaining({ segmentId, segmentField: "unitPrice" }),
    ]);
    act(() => result.current.updateCustomBillingSegment(segmentId, { quantity: 2 }));
    expect(result.current.validationIssues.map(({ segmentField }) => segmentField)).toEqual(["startDate", "unitPrice"]);
    act(() => result.current.removeCustomBillingSegment(segmentId));
    expect(result.current.validationIssues).toEqual([]);
  });

  it("keeps the people on a loaded sheet when its IACUC matches the index", async () => {
    lookupResponse = () =>
      Promise.resolve(Response.json({ items: [{ iacuc: "Z1", pi: "索引PI", owner: "索引负责人" }] }));
    const { result } = renderHook(() => useQuantitySheetEditor(user, "saved", true), { wrapper });
    act(() => result.current.loadForEdit({ ...savedSheet(), pi: "陈晓卿；李壮", owner: "原实验负责人" }));
    await act(async () => result.current.iacucLookup.apply("Z1"));
    await waitFor(() => expect(result.current.iacucMatch?.pi).toBe("索引PI"));
    expect(result.current.draft).toMatchObject({ pi: "陈晓卿；李壮", owner: "原实验负责人" });
  });

  it("discards a pending IACUC fill after starting a new draft", async () => {
    let resolveLookup!: (response: Response) => void;
    lookupResponse = () =>
      new Promise<Response>((resolve) => {
        resolveLookup = resolve;
      });
    const { result } = renderHook(() => useQuantitySheetEditor(user, "entry"), { wrapper });
    await waitFor(() => expect(result.current.initialLoading).toBe(false));
    const originalId = result.current.draft.id;
    const pending = result.current.iacucLookup.apply("Z1");
    act(() => result.current.startNew());
    await act(async () => {
      resolveLookup(Response.json({ items: [{ iacuc: "Z1", pi: "旧请求PI", project: "旧项目" }] }));
      await pending;
    });
    expect(result.current.draft.id).not.toBe(originalId);
    expect(result.current.draft.iacuc).toBe("");
    expect(result.current.draft.pi).toBe("");
    expect(writes).toHaveLength(0);
  });
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));
