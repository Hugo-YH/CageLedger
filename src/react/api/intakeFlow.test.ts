import { afterEach, expect, it, vi } from "vitest";

import { intakeFlowHeaders, measureReviewReady, startIntakeFlow } from "./intakeFlow";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("uses a fresh ephemeral flow per action and limits its browser timing to one entry", () => {
  const first = startIntakeFlow()!;
  const second = startIntakeFlow()!;
  expect(first.id).toMatch(/^[0-9a-f]{32}$/);
  expect(first.id).not.toBe(second.id);
  expect(intakeFlowHeaders(first)).toEqual({
    "X-CageLedger-Flow": first.id,
    "X-CageLedger-Elapsed-Ms": expect.stringMatching(/^\d+$/),
  });
  const clearMeasures = vi.fn();
  const measure = vi.fn();
  vi.stubGlobal("performance", { clearMeasures, measure });
  measureReviewReady(first);
  expect(clearMeasures).toHaveBeenCalledWith("CageLedger.intake.reviewReady");
  expect(measure).toHaveBeenCalledWith("CageLedger.intake.reviewReady", { start: first.start });
});

it("keeps recognition usable when optional browser instrumentation is unavailable", () => {
  vi.stubGlobal("crypto", undefined);
  vi.stubGlobal("performance", undefined);
  expect(intakeFlowHeaders(startIntakeFlow())).toBeUndefined();
  expect(() => measureReviewReady({ id: "0".repeat(32), start: 1 })).not.toThrow();
});
