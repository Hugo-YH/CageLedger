import type { Page } from "@playwright/test";

export type DashboardPlotCalls = { creates: number; updates: number; renders: number; destroys: number };
type DashboardPlotMotion = { initial: Array<boolean | null>; updates: Array<boolean | null> };
type ProbeWindow = Window & {
  __dashboardPlotCalls?: DashboardPlotCalls;
  __dashboardPlotMotion?: DashboardPlotMotion;
};

/** Count real plots lifecycle calls in test-served dependency bytes, without changing the app or G2 behavior. */
export async function installDashboardPlotProbe(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__dashboardPlotCalls", {
      configurable: true,
      value: { creates: 0, updates: 0, renders: 0, destroys: 0 },
    });
    Object.defineProperty(window, "__dashboardPlotMotion", {
      value: { initial: [], updates: [] },
    });
  });
  await page.route(/\/node_modules\/.*\/(?:makeChartComp[^/?]*|useChart)\.js(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    // Instrumentation changes the generated offsets. Avoid copying and serving the
    // now-invalid inline map with every replacement (over 8 MB for the Vite bundle).
    let body = (await response.text()).replace(/\n\/\/# sourceMappingURL=data:application\/json;base64,[^\n]*$/, "\n");
    const changes = [
      [
        "var chartInstance = new ChartClass",
        "globalThis.__dashboardPlotCalls.creates++; globalThis.__dashboardPlotMotion.initial.push(config.animate ?? null); var chartInstance = new ChartClass",
      ],
      [
        "chart.current.update(config);",
        "globalThis.__dashboardPlotCalls.updates++; globalThis.__dashboardPlotMotion.updates.push(config.animate ?? null); chart.current.update(config);",
      ],
      ["chart.current.render();", "globalThis.__dashboardPlotCalls.renders++; chart.current.render();"],
      ["chartInstance.render();", "globalThis.__dashboardPlotCalls.renders++; chartInstance.render();"],
      ["chart.current.destroy();", "globalThis.__dashboardPlotCalls.destroys++; chart.current.destroy();"],
    ];
    for (const [before, after] of changes) {
      if (body.split(before).length !== 2) throw new Error(`Unexpected installed plots lifecycle source: ${before}`);
      body = body.replace(before, after);
    }
    await route.fulfill({ response, body });
  });
}

export function readDashboardPlotMotion(page: Page) {
  return page.evaluate(() => {
    const motion = (window as ProbeWindow).__dashboardPlotMotion;
    if (!motion) throw new Error("Dashboard plot probe was not installed");
    return motion;
  });
}

export function readDashboardPlotCalls(page: Page) {
  return page.evaluate(() => {
    const calls = (window as ProbeWindow).__dashboardPlotCalls;
    if (!calls) throw new Error("Dashboard plot probe was not installed");
    return { ...calls };
  });
}
