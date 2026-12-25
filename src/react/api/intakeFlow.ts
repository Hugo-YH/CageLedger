// Per interaction only. Keep it out of draft data, AI inputs, cache keys and storage.
export interface IntakeFlow {
  readonly id: string;
  readonly start: number;
}

export function startIntakeFlow(): IntakeFlow | undefined {
  try {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return { id: Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""), start: performance.now() };
  } catch {
    return undefined;
  }
}

export function intakeFlowHeaders(flow?: IntakeFlow) {
  if (!flow) return undefined;
  return {
    "X-CageLedger-Flow": flow.id,
    "X-CageLedger-Elapsed-Ms": String(Math.round(Math.max(0, performance.now() - flow.start))),
  };
}

const reviewReady = "CageLedger.intake.reviewReady";

export function measureReviewReady(flow: IntakeFlow) {
  // One local browser timing for the successful React commit, no network call.
  try {
    performance.clearMeasures(reviewReady);
    performance.measure(reviewReady, { start: flow.start });
  } catch {
    // User Timing Level 3 is optional.
  }
}
