import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Occupancy } from "../../../../contracts/infrastructure";
import { emptyOccupancy } from "../../../../domain/cages";
import { IsolatedAntStyles } from "../../../../test/IsolatedAntStyles";
import type * as CageApi from "../../../api/cages";
import type { ModalShell } from "../../../components/WorkspaceUi";
import { SlotEditor } from "./SlotEditor";

const save = vi.hoisted(() => vi.fn());
vi.mock("../../../api/cages", async (importOriginal) => ({
  ...(await importOriginal<typeof CageApi>()),
  useSaveOccupancy: () => ({ mutateAsync: save, isPending: false }),
}));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => ({ success: vi.fn() }) }));
vi.mock("../../../hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => () => Promise.resolve(true) }));
vi.mock("../../../components/WorkspaceUi", () => ({
  ModalShell: ({ children, ariaLabel }: ComponentProps<typeof ModalShell>) => (
    <section role="dialog" aria-label={ariaLabel}>
      {children}
    </section>
  ),
}));

let client: QueryClient;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  save.mockReset();
  save.mockResolvedValue({});
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function showEditor(occupancy: Partial<Occupancy> | null, strain?: string, roomSpecies = "mouse") {
  return render(
    <QueryClientProvider client={client}>
      <SlotEditor
        slot={{ id: "slot-1", rackId: "rack-1", row: 1, col: 1, status: "active" }}
        rack={{ id: "rack-1", roomId: "room-1", name: "笼架一", index: 1, rows: 1, cols: 1 }}
        roomId="room-1"
        roomName="饲养间一"
        roomSpecies={roomSpecies}
        occupancy={occupancy && { ...emptyOccupancy("slot-1", "01-A1", "2026-12-02"), ...occupancy }}
        strain={strain}
        onClose={vi.fn()}
        beginOperation={() => () => true}
      />
    </QueryClientProvider>,
    { wrapper: IsolatedAntStyles },
  );
}

function searchParams(input: RequestInfo | URL) {
  return new URL(String(input), "http://localhost").searchParams;
}

function strainInput() {
  return screen.getByRole("combobox", { name: "品系" });
}

it("opens species defaults on focus and leaves an untouched legacy alias as-is", async () => {
  fetchMock.mockImplementation((input) =>
    Promise.resolve(
      Response.json({ item: searchParams(input).get("q") === "B6" ? "C57BL/6J" : "", items: ["C57BL/6J", "BALB/c"] }),
    ),
  );
  showEditor({ species: "mouse", strainStandard: "B6" });
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.focus(strainInput());
  await waitFor(() => expect(strainInput()).toHaveAttribute("aria-expanded", "true"));
  expect(Object.fromEntries(searchParams(fetchMock.mock.calls[0][0]))).toEqual({ species: "mouse", q: "" });
  expect(await screen.findAllByText("BALB/c")).not.toHaveLength(0);
  fireEvent.blur(strainInput());
  expect(strainInput()).toHaveValue("B6");
  fireEvent.click(screen.getByRole("button", { name: "保存笼位" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ item: expect.objectContaining({ strainStandard: "B6" }), exists: true }),
  );
});

it("uses an edited exact alias on blur and preserves manual entries and explicit clears", async () => {
  fetchMock.mockImplementation((input) => {
    const query = searchParams(input).get("q");
    return Promise.resolve(Response.json({ item: query === "B6" ? "C57BL/6J" : "", items: [] }));
  });
  showEditor({ species: "mouse" }, "继承品系");
  expect(strainInput()).toHaveValue("继承品系");
  fireEvent.focus(strainInput());
  fireEvent.change(strainInput(), { target: { value: "B6" } });
  expect(await screen.findByText("标准品系 C57BL/6J")).toBeVisible();
  fireEvent.blur(strainInput());
  expect(strainInput()).toHaveValue("C57BL/6J");
  fireEvent.focus(strainInput());
  fireEvent.change(strainInput(), { target: { value: "供应商自有编号" } });
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([input]) => searchParams(input).get("q") === "供应商自有编号")).toBe(true),
  );
  fireEvent.blur(strainInput());
  expect(strainInput()).toHaveValue("供应商自有编号");
  fireEvent.focus(strainInput());
  fireEvent.change(strainInput(), { target: { value: "" } });
  fireEvent.blur(strainInput());
  expect(strainInput()).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "保存笼位" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ item: expect.objectContaining({ strainStandard: null }), exists: true }),
  );
});

it("discards a held guinea pig lookup and prefills the strain after choosing rabbit", async () => {
  let finishGuinea!: (response: Response) => void;
  let guineaSignal: AbortSignal | null | undefined;
  fetchMock.mockImplementation((input, init) => {
    if (searchParams(input).get("species") === "guinea_pig") {
      guineaSignal = init?.signal;
      return new Promise((resolve) => {
        finishGuinea = resolve;
      });
    }
    return Promise.resolve(Response.json({ item: "", items: ["新西兰兔"] }));
  });
  showEditor({ species: "guinea_pig" }, "Hartley");
  expect(strainInput()).toHaveValue("Hartley");
  fireEvent.focus(strainInput());
  await waitFor(() => expect(guineaSignal).toBeDefined());

  fireEvent.mouseDown(screen.getByRole("combobox", { name: "物种" }));
  fireEvent.click(await screen.findByText("兔", { exact: true }));
  expect(strainInput()).toHaveValue("新西兰兔");
  expect(guineaSignal?.aborted).toBe(true);
  fireEvent.focus(strainInput());
  expect(await screen.findAllByText("新西兰兔")).not.toHaveLength(0);
  await act(() => {
    finishGuinea(Response.json({ item: "", items: ["Crl:HA"] }));
    return Promise.resolve();
  });
  expect(screen.queryByText("Crl:HA")).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.map(([input]) => Object.fromEntries(searchParams(input)))).toEqual([
    { species: "guinea_pig", q: "" },
    { species: "rabbit", q: "" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "保存笼位" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      item: expect.objectContaining({ species: "rabbit", strainStandard: "新西兰兔" }),
      exists: true,
    }),
  );
});

it("saves the rabbit room default with a new occupancy without a strain lookup", async () => {
  showEditor(null, undefined, "rabbit");
  expect(strainInput()).toHaveValue("新西兰兔");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存笼位" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      item: expect.objectContaining({ species: "rabbit", strainStandard: "新西兰兔" }),
      exists: false,
    }),
  );
});

it.each([
  { saved: "日本大耳白兔", inherited: "新西兰白兔", displayed: "日本大耳白兔" },
  { saved: "新西兰白兔", inherited: undefined, displayed: "新西兰白兔" },
  { saved: undefined, inherited: "Crl:KBL(NZW)", displayed: "Crl:KBL(NZW)" },
  { saved: undefined, inherited: undefined, displayed: "" },
  { saved: null, inherited: "新西兰白兔", displayed: "" },
])("keeps the saved or inherited strain on an existing rabbit occupancy ($saved, $inherited)", (example) => {
  showEditor({ species: "rabbit", strainStandard: example.saved }, example.inherited, "rabbit");
  expect(strainInput()).toHaveValue(example.displayed);
});

it("lets the user clear the prefilled strain before saving a rabbit", async () => {
  showEditor(null, undefined, "rabbit");
  fireEvent.change(strainInput(), { target: { value: "" } });
  expect(strainInput()).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "保存笼位" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      item: expect.objectContaining({ species: "rabbit", strainStandard: null }),
      exists: false,
    }),
  );
});

it("allows manual input for unidentified legacy species without defaulting the dictionary to mouse", () => {
  showEditor({ species: "待核对动物种类" });
  fireEvent.focus(strainInput());
  fireEvent.change(strainInput(), { target: { value: "手动品系" } });
  expect(strainInput()).toHaveValue("手动品系");
  expect(screen.getByText("请选择物种")).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});
