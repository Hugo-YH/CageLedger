import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InspectionCatalogNode, InspectionModuleCode } from "../../api/contracts";
import { InspectionModuleForm } from "./InspectionModuleForms";

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)",
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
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
  vi.unstubAllGlobals();
});

function renderModule(moduleCode: InspectionModuleCode) {
  const mark = vi.fn();
  const nodes: InspectionCatalogNode[] = [
    { moduleCode, id: "a", code: "a", name: "测试类别", nodeType: "CATEGORY" },
    {
      moduleCode,
      id: "b",
      parentId: "a",
      code: "b",
      name: "测试分组",
      nodeType: "SUBCATEGORY",
      config: { presentation: { region: "overall" } },
    },
    { moduleCode, id: "c", parentId: "b", code: "c", name: "测试条目", nodeType: "ITEM" },
  ];
  render(
    <InspectionModuleForm
      moduleCode={moduleCode}
      nodes={nodes}
      answerMap={{}}
      onAnswer={vi.fn()}
      onMarkNormal={mark}
      onFinding={vi.fn()}
      onReference={vi.fn()}
    />,
  );
  return mark;
}

it("opens help once on release when a touch lasts longer than the hover delay", () => {
  vi.useFakeTimers();
  try {
    renderModule("basicAssessment");
    const help = screen.getByRole("button", { name: /巡检说明$/ });
    fireEvent.pointerOver(help, { pointerType: "touch" });
    fireEvent.touchStart(help);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.touchEnd(help);
    fireEvent.pointerOut(help, { pointerType: "touch" });
    fireEvent.click(help);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("tooltip")).toHaveTextContent("每个条目选择正常或异常");
  } finally {
    vi.useRealTimers();
  }
});

function namedHeader(name: RegExp) {
  const toggle = screen.getByRole("button", { name, expanded: false });
  const header = toggle.closest<HTMLElement>(".ant-collapse-header")!;
  expect(within(header).getAllByRole("button")).toHaveLength(2);
  const action = within(header).getByRole("button", { name: "全部正常" });
  expect(toggle).not.toContainElement(action);
  const chevron = toggle.querySelector<HTMLElement>(".inspection-disclosure-chevron")!;
  expect(chevron).toHaveAttribute("aria-hidden", "true");
  return { toggle, action, chevron };
}

it.each(["basicAssessment", "advancedAssessment"] as const)(
  "uses a named mobile disclosure and independent action for %s",
  (moduleCode) => {
    const mark = renderModule(moduleCode);
    const { toggle, action, chevron } = namedHeader(/测试类别/);
    fireEvent.click(action);
    expect(mark).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(chevron);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(toggle, { key: " " });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(mark).toHaveBeenCalledOnce();
  },
);

it("keeps region and subgroup mobile disclosures independent of both bulk actions", async () => {
  const mark = renderModule("abnormalAnimalAssessment");
  const region = namedHeader(/整体状态与行为/);
  fireEvent.keyDown(region.toggle, { key: "Enter" });
  await screen.findByRole("button", { name: /测试分组/ });
  const subgroup = namedHeader(/测试分组/);
  fireEvent.click(subgroup.action);
  expect(region.toggle).toHaveAttribute("aria-expanded", "true");
  expect(subgroup.toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(subgroup.chevron);
  expect(subgroup.toggle).toHaveAttribute("aria-expanded", "true");
  expect(mark).toHaveBeenCalledOnce();
});
