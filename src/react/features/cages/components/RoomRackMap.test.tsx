import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { emptyOccupancy } from "../../../../domain/cages";
import { RoomRackMap } from "./RoomRackMap";

beforeEach(() => {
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
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
});

function room() {
  const racks = ["A", "B"].map((id, index) => ({ id, roomId: "room", name: id, index: index + 1, rows: 3, cols: 4 }));
  const slots = racks.flatMap((rack) =>
    Array.from({ length: rack.rows * rack.cols }, (_, i) => ({
      id: rack.id + (i + 1),
      rackId: rack.id,
      row: Math.floor(i / rack.cols) + 1,
      col: (i % rack.cols) + 1,
      status: i === 0 ? ("active" as const) : ("empty" as const),
    })),
  );
  const today = "2026-09-10";
  const occupancyBySlot = new Map(
    racks.map(({ id }) => [
      id + "1",
      { ...emptyOccupancy(id + "1", id + "1", today), iacuc: "Z01", animalCount: 3, endDate: today },
    ]),
  );
  return {
    racks,
    slots,
    placements: racks.map(({ id }, index) => ({ rackId: id, column: 1 + index * 5, row: 1, rotation: 0 as const })),
    roomName: "饲养间",
    roomSpecies: "mouse",
    today,
    occupancyBySlot,
    projectColors: new Map([["Z01", "blue"]]),
    onSelect: vi.fn(),
  };
}

it("reuses rack previews on selection, but refreshes rotated slots, occupancy and date-sensitive status", () => {
  const props = room();
  const reads = vi.spyOn(props.occupancyBySlot, "get");
  const view = render(<RoomRackMap {...props} zoom={2} />);
  expect(reads).toHaveBeenCalledTimes(props.slots.length);
  const rack = screen.getByRole("button", { name: "A，11 个空位" });
  const select = vi.fn();
  reads.mockClear();
  view.rerender(<RoomRackMap {...props} zoom={2} selectedRackId="A" onSelect={select} />);
  expect(rack).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(rack);
  expect(select).toHaveBeenCalledWith("A", rack);
  expect.soft(reads.mock.calls.length, "slot reads on rack selection").toBe(0);

  reads.mockClear();
  const placements = [{ ...props.placements[0], rotation: 90 as const }, props.placements[1]];
  view.rerender(<RoomRackMap {...props} zoom={2} placements={placements} />);
  expect.soft(reads.mock.calls.length, "slot reads when rotating one rack").toBe(12);
  const slot = rack.querySelector<HTMLElement>(".cage-room-slot")!;
  expect(slot.style.gridArea).toBe("1 / 3");
  expect(slot).toHaveAttribute("data-cage-status", "active");
  expect(slot).toHaveTextContent("3 只");
  const occupancyBySlot = new Map(props.occupancyBySlot);
  occupancyBySlot.set("A1", { ...occupancyBySlot.get("A1")!, animalCount: 5 });
  view.rerender(<RoomRackMap {...props} zoom={2} placements={placements} occupancyBySlot={occupancyBySlot} />);
  expect(slot).toHaveTextContent("5 只");
  view.rerender(
    <RoomRackMap {...props} zoom={2} placements={placements} occupancyBySlot={occupancyBySlot} today="2026-09-11" />,
  );
  expect(slot).toHaveAttribute("data-cage-status", "overdue");
});

it("updates preview colors, zoom, strain and empty counts when the underlying room inputs change", () => {
  const props = room();
  const view = render(<RoomRackMap {...props} />);
  const rack = screen.getByRole("button", { name: "A，11 个空位" });
  const slot = rack.querySelector<HTMLElement>(".cage-room-slot")!;
  expect(slot.style.getPropertyValue("--cage-project-fill")).toBe("blue");
  expect(slot).not.toHaveTextContent("Z01");
  view.rerender(<RoomRackMap {...props} zoom={2} />);
  expect(slot).toHaveTextContent("Z01");
  const occupancyStrains = { [props.occupancyBySlot.get("A1")!.id]: "C57BL/6" };
  view.rerender(<RoomRackMap {...props} zoom={2} occupancyStrains={occupancyStrains} />);
  expect(slot).toHaveTextContent("C57BL/6");
  view.rerender(
    <RoomRackMap {...props} zoom={2} occupancyStrains={occupancyStrains} projectColors={new Map([["Z01", "green"]])} />,
  );
  expect(slot.style.getPropertyValue("--cage-project-fill")).toBe("green");
  const slots = props.slots.map((item) => (item.id === "A2" ? { ...item, status: "reserved" as const } : item));
  view.rerender(<RoomRackMap {...props} slots={slots} />);
  expect(rack).toHaveAccessibleName("A，10 个空位");
  expect(rack.querySelector('[data-cage-status="reserved"]')).toBeInTheDocument();
});

it("skips duplicate snapped drag positions without rereading slots and commits the last position once", () => {
  const props = room();
  const reads = vi.spyOn(props.occupancyBySlot, "get");
  const onMove = vi.fn();
  const commit = vi.fn();
  const view = render(
    <Profiler id="room-map" onRender={commit}>
      <RoomRackMap {...props} onMove={onMove} />
    </Profiler>,
  );
  const board = view.container.querySelector<HTMLElement>(".cage-room-map")!;
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 500));
  const rack = screen.getByRole("button", { name: "A，11 个空位" });
  rack.setPointerCapture = vi.fn();
  const pointer = { pointerId: 1, button: 0, clientY: 100 };
  reads.mockClear();
  fireEvent.pointerDown(rack, { ...pointer, clientX: 100 });
  fireEvent.pointerMove(rack, { ...pointer, clientX: 200 });
  expect(board.querySelector(".cage-room-rack-drop")).toHaveAttribute("data-blocked", "false");
  commit.mockClear();
  for (const clientX of [201, 202, 204]) fireEvent.pointerMove(rack, { ...pointer, clientX });
  expect.soft(commit.mock.calls.length, "commits within the same snapped position").toBe(0);
  commit.mockClear();
  fireEvent.pointerMove(rack, { ...pointer, clientX: 225 });
  expect(commit).toHaveBeenCalled();
  fireEvent.pointerUp(rack, { ...pointer, clientX: 225 });
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ ...props.placements[0], column: 2.25 });
  expect(board.querySelector(".cage-room-rack-drop")).toBeNull();
  expect(reads.mock.calls.length, "slot reads over the whole drag").toBe(0);
});
