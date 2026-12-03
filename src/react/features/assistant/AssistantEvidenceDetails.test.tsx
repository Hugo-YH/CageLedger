import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { AssistantEvidence, AssistantQueryResult } from "../../../contracts/assistant";
import { AssistantEvidenceDetails } from "./AssistantEvidenceDetails";

afterEach(cleanup);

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
