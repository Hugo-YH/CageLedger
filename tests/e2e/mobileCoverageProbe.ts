import { writeFileSync } from "node:fs";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect } from "./fixtures";

export function coverageProbe(page: Page, info: TestInfo, role: string) {
  const evidence: unknown[] = [];
  const requests: string[] = [];
  const serverErrors: string[] = [];
  let started = Date.now();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(request.method() + " " + path);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) serverErrors.push(response.status() + " " + new URL(response.url()).pathname);
  });
  async function snap(view: string, label: string) {
    const size = page.viewportSize()!;
    const file = role + "-" + view + "-" + size.width + "x" + size.height + ".png";
    const resizing = await page.evaluate(
      async (watchCharts) => {
        await document.fonts.ready;
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await frame();
        await frame();
        if (!watchCharts) return;
        // Plots debounce canvas resizing after a breakpoint change. Record the
        // transient width too, then measure the same final layout we capture.
        const main = document.querySelector<HTMLElement>('[data-ui="workspace"]')!;
        const initialOverflow = Math.max(0, main.scrollWidth - main.clientWidth);
        const start = performance.now();
        const changing = () =>
          [...main.querySelectorAll(".ant-dashboard-chart-frame canvas")].some((node) => {
            const parent = node.closest<HTMLElement>(".ant-dashboard-chart-frame");
            return parent && Math.abs(node.getBoundingClientRect().width - parent.clientWidth) > 1;
          });
        while (performance.now() - start < 1500 && (main.scrollWidth > main.clientWidth + 1 || changing()))
          await frame();
        return { initialOverflow, chartResizeWaitMs: Math.round(performance.now() - start) };
      },
      role === "widths" && view === "dashboard",
    );
    const ms = Date.now() - started;
    const scroll =
      role === "widths" && view === "billing-quantity-saved" && (size.width === 375 || size.width === 1440)
        ? await measureScroll(page.locator(".quantity-saved-panel").first())
        : undefined;
    const geometry = await page.evaluate(() => {
      function visible(node: HTMLElement) {
        return (
          !!node.getClientRects().length &&
          !node.closest('[hidden],[aria-hidden="true"]') &&
          getComputedStyle(node).visibility !== "hidden"
        );
      }
      const main = document.querySelector<HTMLElement>('[data-ui="workspace"],main') || document.body;
      function components(container: HTMLElement) {
        const classes = new Set<string>();
        for (const node of container.querySelectorAll<HTMLElement>('[class*="adm-"]')) {
          if (!visible(node)) continue;
          for (const value of node.classList) {
            if (
              /^adm-(?:nav-bar|tab-bar|tabs|safe-area|list|card|tag|steps|collapse|empty|search-bar|selector|check-list|picker|date-picker|popup|form|input|text-area|stepper|checkbox|radio|switch|button|action-sheet|dialog|toast|skeleton|error-block|pull-to-refresh|infinite-scroll|image-uploader|image-viewer|space|grid|notice-bar|badge|spin-loading|dot-loading|result|mask|progress-bar|divider|center-popup|ellipsis|segmented|popover)$/.test(
                value,
              )
            )
              classes.add(value.slice(4));
          }
        }
        return [...classes].sort();
      }
      const controls = [
        ...main.querySelectorAll<HTMLElement>('button,[role="button"],[role="switch"],[role="tab"],input,textarea'),
      ]
        .filter(visible)
        .map((el) => {
          const b = el.getBoundingClientRect();
          return {
            label: (
              el.getAttribute("aria-label") ||
              el.innerText ||
              el.getAttribute("placeholder") ||
              el.tagName
            ).slice(0, 60),
            width: Math.round(b.width),
            height: Math.round(b.height),
          };
        });
      const styleSamples = [
        "[data-ui=workspace-toolbar]",
        ".workspace-body",
        ".adm-nav-bar",
        ".adm-list-body",
        ".adm-input-element",
        ".adm-button",
        ".ant-picker",
        ".ant-select",
        ".ant-btn",
        ".ant-input",
        ".ant-mobile-tabbar",
        ".adm-popup-body",
      ].flatMap((selector) => {
        const element = [...document.querySelectorAll<HTMLElement>(selector)].find(visible);
        if (!element) return [];
        const { display, gridTemplateColumns, minWidth, gap, position, zIndex, fontSize, lineHeight, overflowY } =
          getComputedStyle(element);
        const { height, width } = element.getBoundingClientRect();
        return [
          {
            selector,
            display,
            gridTemplateColumns,
            minWidth,
            gap,
            position,
            zIndex,
            fontSize,
            lineHeight,
            overflowY,
            height,
            width,
          },
        ];
      });
      const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      const js = resources.filter((item) => item.initiatorType === "script");
      return {
        title: main.querySelector(".app-command-bar-title-page, .adm-nav-bar-title, h1, h2")?.textContent,
        styleSamples,
        pageComponents: components(main),
        components: components(document.body),
        documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        workspaceOverflow: Math.max(0, main.scrollWidth - main.clientWidth),
        focused: document.activeElement?.getAttribute("aria-label"),
        controlCount: controls.length,
        below44: controls.filter((c) => c.height < 44 || c.width < 44).slice(0, 25),
        cumulativeScriptRequests: js.length,
        cumulativeScriptEncodedBytes: js.reduce((total, item) => total + item.encodedBodySize, 0),
        firstContentfulPaintMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
        localScrollAreas: [...main.querySelectorAll<HTMLElement>("*")]
          .filter(
            (el) =>
              visible(el) && el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX),
          )
          .slice(0, 12)
          .map((el) => ({ className: el.className, width: el.clientWidth, content: el.scrollWidth })),
      };
    });
    await page.screenshot({ path: info.outputPath(file), animations: "disabled" });
    evidence.push({
      role,
      view,
      label,
      file,
      ...size,
      ...resizing,
      elapsedMs: ms,
      scroll,
      requests: [...requests],
      serverErrors: [...serverErrors],
      ...geometry,
    });
    expect.soft(geometry.documentOverflow, file + " document overflow").toBeLessThanOrEqual(1);
    expect.soft(geometry.workspaceOverflow, file + " main overflow").toBeLessThanOrEqual(1);
    expect.soft(serverErrors, file + " unexpected HTTP 5xx").toEqual([]);
    save();
  }
  function save() {
    writeFileSync(info.outputPath("coverage-" + role + ".json"), JSON.stringify(evidence, null, 2));
    started = Date.now();
    requests.length = 0;
    serverErrors.length = 0;
  }
  function failed(view: string, error: unknown) {
    const message = String(error).slice(0, 600);
    evidence.push({ view, error: message });
    save();
    expect.soft(false, view + " " + message).toBe(true);
  }
  return { snap, failed };
}

// Compute statistics outside the timed loop. For the original 32 intervals
// nearest-rank P50 and P95 are exactly the original sorted indices 15 and 30.
export function intervalSummary(intervalsMs: number[]) {
  const sorted = [...intervalsMs].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  return {
    intervalsMs,
    frames: n,
    p50Ms: sorted[Math.ceil(n * 0.5) - 1],
    p95Ms: sorted[Math.ceil(n * 0.95) - 1],
    maxMs: sorted.at(-1),
    stdDevMs: Math.sqrt(sorted.reduce((sum, t) => sum + (t - mean) ** 2, 0) / n),
    // Chromium rAF timestamps quantize a nominal 60 Hz frame to 16.6–16.8 ms.
    overBudgetRatio: sorted.filter((ms) => ms > 16.8001).length / n,
    atLeast33_4Ratio: sorted.filter((ms) => ms >= 33.3999).length / n,
  };
}

export async function measureScroll(list: Locator) {
  const sample = await list.evaluate(async (el) => {
    let scroller: Element | null = el;
    while (
      scroller &&
      !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)
    )
      scroller = scroller.parentElement;
    const host = scroller ?? document.scrollingElement!;
    const origin = host.scrollTop;
    const range = host.scrollHeight - host.clientHeight - origin;
    let distance = 0;
    const longTasks: { startTime: number; duration: number }[] = [];
    const collect = (entries: PerformanceEntry[]) => {
      for (const { startTime, duration } of entries) longTasks.push({ startTime, duration });
    };
    const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver((list) => collect(list.getEntries()))
      : null;
    observer?.observe({ type: "longtask" });
    const times: number[] = [];
    for (let i = 0; i <= 32; i++) {
      const position = origin + range * (1 - Math.abs(16 - i) / 16);
      host.scrollTo({ top: position, behavior: "instant" });
      const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      times.push(time);
      distance = Math.max(distance, host.scrollTop - origin);
    }
    if (observer) {
      collect(observer.takeRecords());
      observer.disconnect();
    }
    return { distance, range, times, longTasks: observer ? longTasks : null, durationMs: times[32] - times[0] };
  });
  const { times, ...geometry } = sample;
  return { ...geometry, ...intervalSummary(times.slice(1).map((time, i) => time - times[i])) };
}
