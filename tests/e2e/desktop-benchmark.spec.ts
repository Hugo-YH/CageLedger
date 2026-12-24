import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { cpus, release } from "node:os";
import { resolve } from "node:path";
import { expect, test, openNavigationEntry, useRealReleaseAnnouncements } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { settled } from "./desktopCoverageProbe";
import { measureScroll } from "./mobileCoverageProbe";
import { startDesktopProfile } from "./desktopProfile";

import { benchmarkMock, measureWheel, selectHistoricalPageSize } from "./desktopScrollProbe";
import { APP_VERSION } from "../../src/react/version";
import { compareRoutes, traceFilterCycle } from "./desktopTiming";
const mode = process.env.UI_DESKTOP_BENCH;
const label = process.env.UI_DESKTOP_BUILD;
const targets = [
  ["饲养费管理", "已保存数量统计表", ".quantity-saved-list"],
  ["结算管理", "结算列表", ".settlement-candidate-list"],
  ["结算管理", "单据跟踪", ".reimbursement-table"],
] as const;

if (mode && label)
  test("isolated desktop benchmark", async ({ page, browser }) => {
    test.setTimeout(600000);
    page.setDefaultTimeout(15000);
    const output = process.env.CAGELEDGER_E2E_OUTPUT_DIR!;
    const snapshot = resolve("tmp/desktop-performance", label);
    const build = label === "dev" ? null : JSON.parse(readFileSync(resolve(snapshot, "build.json"), "utf8"));
    const historical = build?.sha?.startsWith("f1bfe9ac");
    const diagnostic = mode === "diagnose";
    if (build) expect(build.profile).toBe(diagnostic);
    const health = await (await page.request.get("/api/health")).json();
    expect(health.database).toContain(build ? "cageledger-e2e-desktop-" : "cageledger-e2e-");
    const doc = await (await page.request.get("/app")).text();
    if (build) {
      expect(doc).not.toContain("/@vite/");
      const asset = build.entry.find((path: string) => path.endsWith(".js"));
      expect(doc).toContain(asset);
      const body = await (await page.request.get(asset)).body();
      expect(createHash("sha256").update(body).digest("hex")).toBe(build.assets[asset].sha256);
    } else expect(doc).toContain("/@vite/");
    await prepareCoverage(page, "admin");
    if (!diagnostic) {
      await useRealReleaseAnnouncements(page);
      for (const v of new Set([APP_VERSION, build?.version ?? APP_VERSION]))
        await expect(await page.request.post("/api/release-announcements/" + v + "/acknowledge")).toBeOK();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    const results: unknown[] = [];
    const errors: string[] = [];
    page.on("response", (res) => {
      if (res.status() >= 500) errors.push(new URL(res.url()).pathname);
    });
    const start = Date.now();
    await page.goto("/app");
    await page.locator(".ant-main-menu").waitFor();
    await page.locator('[data-ui="page-skeleton"]:visible').first().waitFor({ state: "hidden" });
    await settled(page);
    const env = {
      label,
      mode,
      version: build?.version,
      sha: build?.sha,
      patch: build?.patch,
      os: release(),
      cpu: cpus()[0].model,
      browser: browser.version(),
      viewport: page.viewportSize(),
      dpr: await page.evaluate(() => devicePixelRatio),
      database: health.database.split("/").slice(-2).join("/"),
    };
    const record = (value: unknown) => {
      results.push(value);
      writeFileSync(resolve(output, "raw.json"), JSON.stringify({ env, results, errors }, null, 2));
    };
    record({ stage: "boot", ms: Date.now() - start });
    const trace = async (name: string) =>
      diagnostic ? startDesktopProfile(page, resolve(output, name), resolve(snapshot, "web-dist")) : async () => {};
    const visit = async (i: number, round: number) => {
      const [group, title, selector] = targets[i];
      const stop = await trace("nav-" + i + "-" + round);
      const started = Date.now();
      await openNavigationEntry(page, group, title);
      await page
        .locator(selector + " tr.ant-table-row")
        .first()
        .waitFor();
      await settled(page);
      record({ stage: "navigation", title, round, ms: Date.now() - started });
      await stop();
    };
    await visit(0, 0);
    if (historical) await selectHistoricalPageSize(page);
    const list = page.locator(".quantity-saved-panel").first();
    await expect(list.locator("tr.ant-table-row")).toHaveCount(20);
    await page.mouse.move(655, 500);
    const header = await list.locator("thead th").allInnerTexts();
    record({ stage: "real", size: 20, round: -1, columns: header, ...(await measureScroll(list)) });
    const stop = await trace("scroll");
    for (let i = 0; i < 5; i++) {
      const sample = await measureScroll(list);
      expect(sample.frames).toBe(32);
      expect(sample.distance).toBeGreaterThan(0);
      record({ stage: "real", size: 20, round: i, columns: header, ...sample });
    }
    await stop();
    if (mode === "compare" || mode === "trial") {
      await compareRoutes(page, record, historical);
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 1093, height: 614 },
      ]) {
        await page.setViewportSize(viewport);
        await page.mouse.move(655, 500);
        await settled(page);
        const columns = await list.locator("thead th").allInnerTexts();
        const travel = viewport.width === 1440 ? 232 : 464;
        for (let round = -1; round < 5; round++) {
          const tag = { stage: "real-20", size: 20, round, viewport, columns };
          const raf = await measureScroll(list);
          expect(raf.distance).toBeGreaterThan(0);
          record({ ...tag, input: "raf", ...raf });
          record({ ...tag, input: "wheel", requestedDistance: travel, ...(await measureWheel(page, list, travel)) });
        }
      }
      await benchmarkMock(page, record, historical);
      expect(errors).toEqual([]);
      return;
    }
    if (mode === "interaction") {
      for (let round = -1; round < 5; round++) {
        record({ stage: "cycle", round, ...(await traceFilterCycle(page)) });
      }
      // performance.memory can report the same rounded bucket for every view.
      // Sample retained heap with GC in the diagnostic job only, after each round trip.
      const session = await page.context().newCDPSession(page);
      try {
        for (let round = -1; round < 5; round++) {
          await visit(1, round);
          await visit(0, round);
          await expect(list.locator("tr.ant-table-row")).toHaveCount(20);
          const allocated = await session.send("Runtime.getHeapUsage");
          await session.send("HeapProfiler.collectGarbage");
          const retained = await session.send("Runtime.getHeapUsage");
          const counters = await session.send("Memory.getDOMCounters");
          record({ stage: "memory", round, allocated, retained, counters });
        }
      } finally {
        await session.detach();
      }
      expect(errors).toEqual([]);
      return;
    }
    if (mode === "factors") {
      for (const [variant, css] of [
        ["original", "/* unchanged */"],
        [
          "edge",
          ".quantity-saved-list tbody tr {box-shadow:none!important;} .quantity-saved-list tbody tr > td:first-child {transition:box-shadow var(--motion-base) var(--ease-standard)!important} .quantity-saved-list tbody tr:hover > td:first-child {box-shadow:inset 3px 0 0 color-mix(in srgb,var(--primary) 24%,transparent)}",
        ],
        ["paint", ".quantity-saved-list tbody td:not(:last-child) {contain:paint}"],
      ]) {
        const tag = await page.addStyleTag({ content: css });
        await settled(page);
        for (let round = -1; round < 5; round++) {
          record({ stage: "factor", variant, round, input: "raf", ...(await measureScroll(list)) });
          record({ stage: "factor", variant, round, input: "wheel", ...(await measureWheel(page, list)) });
        }
        await tag.evaluate((el) => el.parentNode?.removeChild(el));
      }
      expect(errors).toEqual([]);
      return;
    }
    await visit(1, 0);
    await visit(2, 0);
    await visit(0, 1);
    await visit(1, 1);
    expect(errors).toEqual([]);
  });
