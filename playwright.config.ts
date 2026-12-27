import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

const e2ePort = Number(process.env.CAGELEDGER_E2E_PORT || "5183");
const e2eApiPort = Number(process.env.CAGELEDGER_E2E_API_PORT || "5184");
const docsPort = Number(process.env.CAGELEDGER_DOCS_PORT || String(e2ePort + 2));
const e2eBaseUrl = `http://127.0.0.1:${e2ePort}`;
const bench = process.env.UI_DESKTOP_BENCH;
const production = bench && process.env.UI_DESKTOP_BUILD !== "dev";
const checkedBuild = process.env.CAGELEDGER_E2E_BUILD === "1";
const evidence = process.env.CAGELEDGER_E2E_OUTPUT_DIR;
// Capturing documentation creates a fictional dataset and must run on its own.
// Keep it outside default *.spec.ts collection; the managed file target opts in.
const explicitCapture = process.argv.some((argument) =>
  /(?:^|[/\\])(?:documentation-capture|ui-ux-review)\.capture\.ts$/.test(argument),
);
if (explicitCapture && process.argv.some((argument) => /\.spec\.ts$/.test(argument))) {
  throw new Error("Screenshot capture files must run separately from the business regression suite.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  ...(explicitCapture ? { testMatch: "**/*.capture.ts" } : {}),
  fullyParallel: false,
  // E2E uses one ephemeral SQLite database. A single worker keeps shared
  // infrastructure fixtures deterministic across every local and CI run.
  workers: 1,
  globalTimeout: 60 * 60 * 1000,
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: {
    timeout: process.env.CI ? 15_000 : 5_000,
  },
  retries: 1,
  failOnFlakyTests: true,
  outputDir: evidence ? resolve(evidence, "artifacts") : undefined,
  reporter: evidence
    ? [
        ["list"],
        ["json", { outputFile: resolve(evidence, "results.json") }],
        ["html", { outputFolder: resolve(evidence, "report"), open: "never" }],
      ]
    : process.env.CI
      ? [["list"], ["html", { open: "never" }]]
      : "list",
  use: {
    baseURL: e2eBaseUrl,
    trace: bench ? "off" : "retain-on-failure",
    video: "off",
    screenshot: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: checkedBuild
      ? "node scripts/run_python.mjs scripts/e2e_build_server.py"
      : production
        ? "node scripts/run_python.mjs scripts/desktop_perf_server.py"
        : `CAGELEDGER_EPHEMERAL_DB=1 CAGELEDGER_DEV_PORT=${e2ePort} CAGELEDGER_DEV_API_PORT=${e2eApiPort} CAGELEDGER_DOCS_PORT=${docsPort} npm run dev`,
    env: { CAGELEDGER_DEV_HOST: "127.0.0.1", CAGELEDGER_DEV_ORIGIN: "" },
    url: `${e2eBaseUrl}/api/health`,
    reuseExistingServer: !checkedBuild && !bench && process.env.CAGELEDGER_E2E_REUSE === "1",
    timeout: 120_000,
    // Teardown is separate from test/assertion budgets. Let the owned launcher
    // close its PDF renderer before Playwright's bounded force-stop fallback.
    gracefulShutdown: { signal: "SIGTERM", timeout: 150_000 },
  },
});
