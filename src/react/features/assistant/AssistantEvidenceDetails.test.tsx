import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantEvidence, AssistantQueryResult } from "../../../contracts/assistant";
import { AssistantEvidenceDetails } from "./AssistantEvidenceDetails";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("ties each claim to this turn's original result index and offers only authorized record navigation", async () => {
  const result: AssistantQueryResult = {
    dataset: "quantity_sheets",
    label: "登记明细",
    grain: "每行一张表",
    columns: [{ key: "balance", label: "笼数", type: "integer" }],
    rows: [{ balance: 8 }],
    targets: [{ view: "billing-quantity-saved", sheetId: "sheet-A" }],
    nextOffset: null,
  };
  const evidence: AssistantEvidence = {
    basis: "各自按来源核实",
    completeness: "complete",
    detailMode: "expanded",
    items: [
      { label: "三月结余", basis: "截至当天的登记", unit: "笼", period: "2026-03", resultIndexes: [1, -1, 6, 1, 0.3] },
    ],
  };
  const props = {
    results: [{ ...result, label: "空的匹配", rows: [] }, result],
    hasMessage: true,
    evidence,
    mobile: true,
    locate: vi.fn(),
  };
  const { rerender } = render(<AssistantEvidenceDetails {...props} canLocate={() => false} />);
  fireEvent.click(screen.getByRole("button", { name: "查看依据" }));
  const note = within(screen.getByRole("list", { name: "分项依据" }));
  await waitFor(() => expect(note.getByText("三月结余")).toBeVisible());
  expect(note.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(note.getByRole("button", { name: "查看登记明细" }));
  expect(screen.getByRole("region", { name: "登记明细查询依据" })).toHaveFocus();
  rerender(<AssistantEvidenceDetails {...props} canLocate={() => true} />);
  fireEvent.click(note.getByRole("button", { name: "打开原记录" }));
  expect(props.locate).toHaveBeenCalledWith(result.targets![0]);
});

it("opens the evidence once and focuses the requested result from the conclusion links", async () => {
  const result: AssistantQueryResult = {
    dataset: "feedback",
    label: "反馈明细",
    grain: "反馈",
    columns: [{ key: "title", label: "标题", type: "text" }],
    rows: [{ title: "导航建议" }],
    nextOffset: null,
  };
  const evidence: AssistantEvidence = {
    basis: "站内反馈",
    completeness: "complete",
    detailMode: "collapsed",
    items: [{ label: "上月反馈", basis: "站内登记记录", unit: "条", resultIndexes: [0, 1] }],
  };
  render(
    <AssistantEvidenceDetails
      results={[{ ...result, label: "反馈汇总" }, result]}
      evidence={evidence}
      hasMessage
      mobile={false}
      canLocate={() => false}
      locate={vi.fn()}
    />,
  );
  const disclosure = screen.getByRole("button", { name: "查看依据" });
  const links = within(screen.getByRole("group", { name: "查看结论依据" }));
  expect(disclosure).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(links.getByRole("button", { name: "上月反馈依据 · 反馈明细" }));
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await waitFor(() => expect(screen.getByRole("region", { name: "反馈明细查询依据" })).toHaveFocus());

  fireEvent.click(links.getByRole("button", { name: "上月反馈依据 · 反馈汇总" }));
  expect(screen.getByRole("region", { name: "反馈汇总查询依据" })).toHaveFocus();
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
});
