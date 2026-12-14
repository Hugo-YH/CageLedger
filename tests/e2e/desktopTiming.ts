import type { Page } from "@playwright/test";
import { expect, openNavigationEntry } from "./fixtures";
import { selectHistoricalPageSize } from "./desktopScrollProbe";
import { settled } from "./desktopCoverageProbe";

export const routes = [
  ["饲养费管理", "已保存数量统计表", ".quantity-saved-list", "billing-quantity-saved"],
  ["结算管理", "结算列表", ".settlement-candidate-list", "billing-settlement"],
  ["结算管理", "单据跟踪", ".reimbursement-table", "workflow-center"],
  ["技术服务费管理", "已保存技术服务明细", ".technical-service-table-region", "technical-service-saved"],
] as const;

export async function navigateMeasured(page: Page, i: number) {
  const [group, title, selector, view] = routes[i];
  // Start before expanding the menu. Measure in the page clock so Playwright's
  // polling cadence and protocol transport don't quantize the four milestones.
  const clock = await page.evaluateHandle(
    ({ selector, view }) => {
      const start = performance.now();
      const events: { startTime: number; duration: number }[] = [];
      const observer = new PerformanceObserver((list) => {
        for (const task of list.getEntries()) events.push({ startTime: task.startTime, duration: task.duration });
      });
      observer.observe({ type: "longtask" });
      let firstMs = 0,
        dataMs = 0,
        interactiveMs = 0,
        stableMs = 0;
      let previous = "",
        frames = 0;
      function frame() {
        const elapsed = performance.now() - start;
        if (elapsed > 20000) return;
        const current = JSON.parse(localStorage.getItem("cageledger.ui.v2") || "{}").activeView;
        const root = document.querySelector(selector);
        if (current === view && (root || document.querySelector('[data-ui="page-skeleton"]'))) firstMs ||= elapsed;
        const row = root?.querySelector("tr.ant-table-row");
        if (current === view && row && row.getClientRects().length) {
          dataMs ||= elapsed;
          const button = root?.querySelector<HTMLElement>("th button:enabled, tr.ant-table-row button:enabled");
          if (button && !root?.closest('[aria-busy="true"]') && !document.querySelector('[data-ui="page-skeleton"]')) {
            const rect = button.getBoundingClientRect();
            if (
              rect.width &&
              rect.height &&
              getComputedStyle(button).visibility !== "hidden" &&
              getComputedStyle(button).pointerEvents !== "none"
            ) {
              interactiveMs ||= elapsed;
              const geometry = [row, root!, button]
                .map((el) => {
                  const r = el.getBoundingClientRect();
                  return [r.x, r.y, r.width, r.height].map(Math.round).join(",");
                })
                .join("/");
              frames = geometry === previous ? frames + 1 : 1;
              previous = geometry;
              if (frames >= 3 && document.fonts.status === "loaded") {
                stableMs = elapsed;
                return;
              }
            }
          }
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
      return {
        read: async () => {
          while (!stableMs && performance.now() - start < 20000) await new Promise(requestAnimationFrame);
          observer.disconnect();
          const resources = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
            .filter((r) => r.startTime >= start)
            .map((r) => ({
              name: new URL(r.name).pathname,
              at: r.startTime - start,
              ms: r.duration,
              bytes: r.transferSize,
            }));
          const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
          return {
            firstMs,
            dataMs,
            interactiveMs,
            stableMs,
            events,
            resources,
            heap: memory?.usedJSHeapSize,
            nodes: document.getElementsByTagName("*").length,
          };
        },
      };
    },
    { selector, view },
  );
  try {
    await openNavigationEntry(page, group, title);
    const measured = await clock.evaluate((timer) => timer.read());
    expect(measured.stableMs, title + " did not settle").toBeGreaterThan(0);
    return { title, ...measured };
  } finally {
    await clock.dispose();
  }
}

export async function boot(page: Page, cold: boolean) {
  if (cold) {
    const session = await page.context().newCDPSession(page);
    await session.send("Network.clearBrowserCache");
    await session.detach();
  }
  const start = Date.now();
  await page.goto("/app");
  await page.locator(".ant-main-menu").waitFor();
  await page.locator(".ant-dashboard-view").waitFor();
  await page.locator('[data-ui="page-skeleton"]:visible').first().waitFor({ state: "hidden" });
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".ant-dashboard-chart-loading")].every((node) => {
      const rect = node.getBoundingClientRect();
      return !node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }),
  );
  await settled(page);
  const ms = Date.now() - start;
  return {
    stage: "start",
    cold,
    ms,
    ...(await page.evaluate(() => {
      performance.setResourceTimingBufferSize(4000);
      const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      const scripts = resources.filter((r) => /\.(js|css)$/.test(new URL(r.name).pathname));
      return {
        api: resources.filter((r) => new URL(r.name).pathname.startsWith("/api/")).length,
        bytes: scripts.reduce((sum, r) => sum + r.transferSize, 0),
        cache: scripts.filter((r) => !r.transferSize).length,
        scripts: scripts.length,
      };
    })),
  };
}

export async function filterMeasured(page: Page) {
  const rows = page.locator(".quantity-saved-list tr.ant-table-row");
  const trigger = page.getByRole("button", { name: "筛选IACUC", exact: true }).first();
  const start = Date.now();
  await trigger.click();
  const panel = page.locator(".table-filter-panel:visible");
  const option = panel.getByRole("checkbox", { name: /Z2099125/ });
  await expect(option).toBeEnabled();
  await settled(page);
  const openMs = Date.now() - start;
  const apply = Date.now();
  await option.click();
  await expect(option).toBeChecked();
  await panel.getByRole("button", { name: "完成", exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Z2099125");
  await settled(page);
  const applyMs = Date.now() - apply;
  // Reset outside both timed phases. A visible leaving popover is no longer
  // interactive. Verify the next open panel before clearing the active filter.
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(option).toBeChecked();
  await panel.getByRole("button", { name: "清空", exact: true }).click();
  await expect(option).not.toBeChecked();
  await panel.getByRole("button", { name: "完成", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await settled(page);
  return { openMs, applyMs };
}

export async function compareRoutes(page: Page, record: (value: unknown) => void, historical: boolean) {
  const rounds = process.env.UI_DESKTOP_BENCH === "trial" ? 1 : 5;
  const requests: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/")) requests.push(r.method() + " " + url.pathname);
  });
  const visit = async (i: number, round: number, phase: string) => {
    const at = requests.length;
    const measurement = await navigateMeasured(page, i);
    record({ stage: "navigation", phase, round, ...measurement, requests: requests.slice(at) });
  };
  // The backend is already seeded. Every new document gets a fresh QueryClient.
  // Keep the same hardware, cookies, menu sequence, dataset and viewport.
  for (let round = -1; round < rounds; round++) {
    await page.evaluate(() => localStorage.removeItem("cageledger.ui.v2"));
    record({ ...(await boot(page, true)), round });
    record({ ...(await boot(page, false)), round });
    for (let i = 0; i < routes.length; i++) await visit(i, round, "first");
    for (let i = 0; i < routes.length; i++) await visit(i, round, "repeat");
  }
  await visit(0, -1, "return");
  if (historical) await selectHistoricalPageSize(page);
  for (let round = -1; round < rounds; round++) {
    const at = requests.length;
    record({ stage: "filter", round, ...(await filterMeasured(page)), requests: requests.slice(at) });
  }
}

// Separate from acceptance timing. Split Playwright actionability / locator waits
// from the page's own work after the click, including a possible outgoing overlay.
export async function traceFilterCycle(page: Page) {
  const timeline = await page.evaluateHandle(() => {
    const start = performance.now();
    let click = 0;
    let ready = 0;
    let checking = 0;
    const motion: { type: string; at: number; name: string }[] = [];
    const overlays = () =>
      [...document.querySelectorAll(".ant-popover")].filter((el) => el.querySelector(".table-filter-panel"));
    const outgoing = overlays().map((el) => el.className);
    const animation = (e: AnimationEvent) => {
      if (e.target instanceof Element && e.target.matches(".ant-popover")) {
        motion.push({ type: e.type, at: performance.now() - start, name: e.animationName });
      }
    };
    const sample = () => {
      const option = [...document.querySelectorAll(".table-filter-options label")].find((el) =>
        el.textContent?.includes("Z2099125"),
      );
      if (option?.getClientRects().length && option.querySelector("input:enabled")) ready = performance.now() - start;
      else checking = requestAnimationFrame(sample);
    };
    const capture = (e: MouseEvent) => {
      if (click || !(e.target instanceof Element) || !e.target.closest('button[aria-label="筛选IACUC"]')) return;
      click = performance.now() - start;
      checking = requestAnimationFrame(sample);
    };
    document.addEventListener("click", capture, true);
    document.addEventListener("animationstart", animation, true);
    document.addEventListener("animationend", animation, true);
    return () => {
      cancelAnimationFrame(checking);
      document.removeEventListener("click", capture, true);
      document.removeEventListener("animationstart", animation, true);
      document.removeEventListener("animationend", animation, true);
      return { outgoing, motion, clickMs: click, clickToOptionsMs: ready - click, cycleMs: performance.now() - start };
    };
  });
  try {
    const measured = await filterMeasured(page);
    const split = await timeline.evaluate((finish) => finish());
    expect(split.clickMs).toBeGreaterThan(0);
    expect(split.clickToOptionsMs).toBeGreaterThan(0);
    return { ...measured, ...split };
  } finally {
    await timeline.dispose();
  }
}
