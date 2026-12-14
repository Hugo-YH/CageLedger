import type { Page, Locator } from "@playwright/test";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { expect, openSavedQuantitySheets } from "./fixtures";
import { settled } from "./desktopCoverageProbe";
import { measureScroll, intervalSummary } from "./mobileCoverageProbe";

// Shared with the long-list safety test. The only source of template data is its isolated server.
export async function mockQuantityPages(page: Page) {
  const total = 10000;
  const idReads: number[] = [];
  const pages: { limit: number; offset: number; count: number }[] = [];
  const unexpected: string[] = [];
  const firstPi = "大规模显示验证用合成课题组".repeat(5);
  const sample = await page.request.get("/api/quantity-sheets?view=summary&limit=1&offset=0");
  await expect(sample).toBeOK();
  const template = (await sample.json()).items[0];
  expect(template?.id).toBeTruthy();
  await page.route("**/api/quantity-sheets**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.pathname.includes("load-test-")) {
      unexpected.push(route.request().method() + " " + url.pathname);
      return route.abort();
    }
    if (url.pathname !== "/api/quantity-sheets") return route.continue();
    const params = url.searchParams;
    const filtered = Boolean(JSON.parse(params.get("columnFilters") ?? "{}").iacuc?.length);
    const count = filtered ? 1 : total;
    const offset = Number(params.get("offset") ?? 0);
    const limit = Number(params.get("limit"));
    const ids = params.get("view") === "ids";
    if (ids) idReads.push(offset);
    else pages.push({ limit, offset, count });
    const items = Array.from({ length: Math.min(limit, count - offset) }, (_, i) => {
      const n = i + offset;
      const id = "load-test-" + n;
      if (ids) return { id };
      return {
        ...template,
        id,
        iacuc: "L" + (9000000 + n),
        pi: n === 0 ? firstPi : "测试组" + n,
        roomName: n % 2 ? "模拟房间" : "长名称显示验证合成饲养间".repeat(3),
        manager: n % 4 ? "模拟登记员" : "",
        lockedForSettlement: n % 3 === 0,
      };
    });
    return route.fulfill({
      json: {
        items,
        page: {
          total: count,
          limit,
          offset,
          hasMore: offset + items.length < count,
        },
      },
    });
  });
  await page.route("**/api/filter-options?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("list") !== "quantity-sheets" || params.get("column") !== "iacuc") return route.continue();
    return route.fulfill({
      json: { items: ["L9000000", "L9000001"].map((value) => ({ value, label: value, count: 1 })) },
    });
  });
  return { total, idReads, pages, unexpected, firstPi };
}

// Absolute deadlines avoid accumulating a full extra frame per driver round-trip.
// Capture actual wheel dispatch times as well as rAFs. A returned wheel promise
// alone does not imply that the compositor has reached the requested position.
export async function measureWheel(page: Page, list: Locator, travelPx?: number) {
  const point = await list.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      x: Math.round((Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2),
      y: Math.round((Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2),
    };
  });
  await page.mouse.move(point.x, point.y);
  const controller = await list.evaluateHandle(async (node) => {
    let parent: Element | null = node;
    while (
      parent &&
      !(/auto|scroll/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight + 1)
    )
      parent = parent.parentElement;
    const host = parent ?? document.scrollingElement!;
    host.scrollTo({ top: 0, behavior: "instant" });
    const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
    await frame();
    const times: number[] = [];
    const offsets: number[] = [];
    const longTasks: { startTime: number; duration: number }[] = [];
    const collect = (entries: PerformanceEntry[]) => {
      for (const { startTime, duration } of entries) longTasks.push({ startTime, duration });
    };
    const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver((list) => collect(list.getEntries()))
      : null;
    let running = true;
    function sample(t: number) {
      times.push(t);
      offsets.push(host.scrollTop);
      if (running) requestAnimationFrame(sample);
    }
    return {
      start: async () => {
        const range = host.scrollHeight - host.clientHeight;
        observer?.observe({ type: "longtask" });
        sample(await frame());
        return range;
      },
      reached: async (goal: number) => {
        const deadline = performance.now() + 2500;
        while (Math.abs(host.scrollTop - goal) > 1 && performance.now() < deadline) await frame();
        await frame();
        return host.scrollTop;
      },
      finish: () => {
        running = false;
        if (observer) {
          collect(observer.takeRecords());
          observer.disconnect();
        }
        return { times, offsets, longTasks: observer ? longTasks : null };
      },
    };
  });
  try {
    const range = await controller.evaluate((recorder) => recorder.start());
    const plannedDistance = Math.min(Math.round(travelPx ?? range), range);
    expect(plannedDistance, "native wheel needs a nonempty scroll range").toBeGreaterThan(0);
    const dispatchMs: number[] = [];
    const start = performance.now();
    const stepMs = 1000 / 60;
    for (const dir of [1, -1]) {
      const phase = performance.now();
      for (let step = 1; step <= 16; step++) {
        const wait = phase + (step - 1) * stepMs - performance.now();
        if (wait > 0) await delay(wait);
        dispatchMs.push(performance.now() - start);
        const delta = Math.round((step * plannedDistance) / 16) - Math.round(((step - 1) * plannedDistance) / 16);
        await page.mouse.wheel(0, dir * delta);
      }
      const target = dir === 1 ? plannedDistance : 0;
      const actual = await controller.evaluate((recorder, goal) => recorder.reached(goal), target);
      expect(Math.abs(actual - target), "wheel must reach both endpoints").toBeLessThanOrEqual(1);
    }
    const { times, offsets, longTasks } = await controller.evaluate((recorder) => recorder.finish());
    expect(times.length).toBeGreaterThan(1);
    return {
      range,
      plannedDistance,
      stepMs,
      dispatchMs,
      offsets,
      longTasks,
      distance: Math.max(...offsets),
      durationMs: times[times.length - 1] - times[0],
      ...intervalSummary(times.slice(1).map((t, i) => t - times[i])),
    };
  } finally {
    await controller.evaluate((recorder) => recorder.finish());
    await controller.dispose();
  }
}

// Keep the full-range rAF protocol even on very tall pages. Native input uses
// fixed travel per viewport/dataset across builds and logs any geometry cap.
const wheelDistances = { 10: 240, 20: 464, 50: 1800, 100: 4000 } as const;

// f1bfe9ac used a per-document default of ten. Select twenty through its own UI,
// without changing the historical bundle, the API page size or the asserted row count.
export async function selectHistoricalPageSize(page: Page) {
  const rows = page.locator(".quantity-saved-list tr.ant-table-row");
  await expect(rows).toHaveCount(10);
  await page.getByLabel("每页显示条数", { exact: true }).first().click();
  await page.getByRole("option", { name: "20 条/页", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await settled(page);
}

export async function benchmarkMock(page: Page, record: (r: unknown) => void, historical: boolean) {
  const { pages, total, unexpected } = await mockQuantityPages(page);
  const desktop = { width: 1440, height: 900 };
  const compact = { width: 1093, height: 614 };
  await page.setViewportSize(desktop);
  await page.evaluate(() => {
    localStorage.removeItem("cageledger.ui.v2");
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("cageledger:list-layout:v1:") && key.includes("quantity-saved")) localStorage.removeItem(key);
    }
  });
  await page.goto("/app");
  await openSavedQuantitySheets(page);
  if (historical) await selectHistoricalPageSize(page);
  const list = page.locator(".quantity-saved-list");
  const rows = list.locator("tr.ant-table-row");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText("L9000000");
  const scrollTop = async () => {
    await list.evaluate((node) => {
      let parent: Element | null = node;
      while (parent) {
        if (parent.scrollTop > 0) parent.scrollTo({ top: 0, behavior: "instant" });
        parent = parent.parentElement;
      }
    });
    await settled(page);
  };
  for (const size of [10, 20, 50, 100] as const) {
    const change = performance.now();
    await page.getByLabel("每页显示条数", { exact: true }).first().click();
    await page.getByRole("option", { name: size + " 条/页", exact: true }).click();
    await expect(rows).toHaveCount(size);
    await expect(rows.last()).toContainText("L" + (9000000 + size - 1));
    await settled(page);
    record({ stage: "mock-size", size, ms: performance.now() - change, total });
    for (const viewport of size === 10 ? [desktop, compact] : [desktop]) {
      await page.setViewportSize(viewport);
      await scrollTop();
      const columns = await list.locator("thead th").allInnerTexts();
      const travelPx = wheelDistances[size];
      for (let round = -1; round < 5; round++) {
        const tag = { stage: "mock", size, round, viewport, total, columns };
        const raf = await measureScroll(list);
        expect(raf.frames).toBe(32);
        if (raf.distance <= 1 && size === 10 && viewport === desktop) {
          record({ ...tag, input: "no-range", range: raf.range });
          break;
        }
        expect(raf.distance).toBeGreaterThan(size === 100 ? 1000 : 1);
        record({ ...tag, input: "raf", ...raf });
        const wheel = await measureWheel(page, list, travelPx);
        record({ ...tag, input: "wheel", requestedDistance: travelPx, ...wheel });
      }
    }
    await page.setViewportSize(desktop);
    await settled(page);
    for (let round = -1; round < 5; round++) {
      for (const direction of ["next", "prev"]) {
        const from = direction === "next" ? size : 0;
        const at = performance.now();
        const requests = pages.length;
        await page.locator(".quantity-saved-pagination .ant-pagination-" + direction).click();
        await expect(rows.first()).toContainText("L" + (9000000 + from));
        await expect(rows).toHaveCount(size);
        await settled(page);
        record({
          stage: "mock-page",
          round,
          size,
          total,
          direction,
          ms: performance.now() - at,
          requests: pages.slice(requests),
        });
      }
    }
  }
  expect(unexpected).toEqual([]);
}
