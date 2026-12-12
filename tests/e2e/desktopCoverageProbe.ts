import { writeFileSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { expect } from "./fixtures";
import { measureScroll } from "./mobileCoverageProbe";

export async function settled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await frame();
    await frame();
  });
}

export function desktopCoverageProbe(page: Page, info: TestInfo, role: string) {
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
    await settled(page);
    const elapsedMs = Date.now() - started;
    const geometry = await page.evaluate(
      async (watchCharts) => {
        const main = document.querySelector<HTMLElement>('[data-ui="workspace"],main') || document.body;
        const initialOverflow = Math.max(0, main.scrollWidth - main.clientWidth);
        const start = performance.now();
        // CSS can shrink the canvas before G2 updates its pixels. Compare ratios in CSS pixels at any DPR.
        const chartSizes = () =>
          [...main.querySelectorAll<HTMLElement>(".ant-dashboard-chart-frame")]
            .filter((frame) => visible(frame) && !frame.querySelector(".ant-dashboard-chart-empty"))
            .map((frame) => {
              const canvas = frame.querySelector("canvas");
              const { width, height } = canvas?.getBoundingClientRect() ?? { width: 0, height: 0 };
              const pixelWidth = canvas?.width ?? 0;
              const pixelHeight = canvas?.height ?? 0;
              const frameWidth = frame.clientWidth;
              const ready =
                width > 0 &&
                height > 0 &&
                pixelWidth > 0 &&
                pixelHeight > 0 &&
                Math.abs(width - frameWidth) <= 1 &&
                Math.abs((pixelWidth / pixelHeight) * height - width) <= 1;
              return { frameWidth, width, height, pixelWidth, pixelHeight, ready };
            });
        const initialCharts = watchCharts ? chartSizes() : undefined;
        let charts = initialCharts;
        let stableFrames = 0;
        if (watchCharts) {
          while (performance.now() - start < 1500 && stableFrames < 2) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            charts = chartSizes();
            const ready = charts.length > 0 && charts.every((chart) => chart.ready);
            stableFrames = ready && main.scrollWidth <= main.clientWidth + 1 ? stableFrames + 1 : 0;
          }
        }
        const chartResizeWaitMs = Math.round(performance.now() - start);
        function visible(node: HTMLElement) {
          return (
            !!node.getClientRects().length &&
            !node.closest('[hidden],[aria-hidden="true"]') &&
            getComputedStyle(node).visibility !== "hidden"
          );
        }
        function components(container: HTMLElement) {
          const classes = new Set<string>();
          for (const node of container.querySelectorAll<HTMLElement>('[class*="ant-"]')) {
            if (!visible(node)) continue;
            for (const value of node.classList) {
              if (
                /^ant-(?:layout|menu|breadcrumb|tabs|table|pagination|descriptions|steps|list|card|tag|collapse|empty|select|segmented|cascader|tree-select|picker|modal|drawer|form|input|input-number|checkbox|radio|switch|btn|notification|message|skeleton|result|upload|image|space|flex|badge|spin|progress|divider|popover|tooltip|dropdown|alert|statistic|tree|calendar|timeline|float-btn|transfer|avatar|anchor|qrcode|tour)$/.test(
                  value,
                )
              )
                classes.add(value.slice(4));
            }
          }
          return [...classes].sort();
        }
        const all = (root: ParentNode, selector: string) =>
          [...root.querySelectorAll<HTMLElement>(selector)].filter(visible);
        const rect = (el: HTMLElement) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
        };
        const styleSamples = [
          ".ant-layout-sider",
          ".ant-main-menu",
          ".ant-breadcrumb",
          "[data-ui=workspace-toolbar]",
          ".workspace-body",
          ".app-command-bar-title-page",
          ".ant-table",
          ".ant-table-thead th",
          ".ant-table-tbody td",
          ".ant-picker",
          ".ant-select",
          ".ant-btn",
          ".ant-input",
          ".ant-form-item",
          ".ant-modal",
          ".ant-drawer-content",
        ].flatMap((selector) => {
          const node = all(document, selector)[0];
          if (!node) return [];
          const {
            display,
            gridTemplateColumns,
            minWidth,
            gap,
            position,
            zIndex,
            fontSize,
            lineHeight,
            overflowY,
            color,
            backgroundColor,
          } = getComputedStyle(node);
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
              color,
              backgroundColor,
              ...rect(node),
            },
          ];
        });
        const table = all(main, ".ant-table")[0];
        const rows = table ? all(table, "tbody > tr.ant-table-row") : [];
        const heads = table ? all(table, "thead th") : [];
        const cells = rows[0] ? all(rows[0], "td") : [];
        const columns = heads.map((th, index) => ({
          name: th.innerText.slice(0, 42),
          align: getComputedStyle(th).textAlign,
          ...rect(th),
          cell: cells[index] ? { ...rect(cells[index]), align: getComputedStyle(cells[index]).textAlign } : undefined,
        }));
        const unlabelled = all(document, 'button,[role="button"]')
          .filter(
            (button) =>
              !button.innerText.trim() &&
              !button.getAttribute("aria-label") &&
              !button.getAttribute("aria-labelledby") &&
              !button.title &&
              !button.querySelector("[aria-label], img[alt]"),
          )
          .map((el) => el.className)
          .slice(0, 25);
        const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
        const js = resources.filter((item) => item.initiatorType === "script");
        const dialogs = all(document, '[role="dialog"]');
        const title = main.querySelector(".app-command-bar-title-page, h1, h2");
        const commands = all(main, '[data-ui="workspace-toolbar"]');
        return {
          title: title?.textContent,
          desktopNavigation: Boolean(document.querySelector('[data-ui="sidebar"]')?.getBoundingClientRect().width),
          initialOverflow,
          chartResizeWaitMs,
          chartResize: watchCharts ? { initialCharts, charts, stableFrames } : undefined,
          theme: document.documentElement.dataset.theme,
          styleSamples,
          pageComponents: components(main),
          components: components(document.body),
          dialogComponents: dialogs.length ? components(dialogs[dialogs.length - 1]) : [],
          documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          workspaceOverflow: Math.max(0, main.scrollWidth - main.clientWidth),
          workspace: rect(main),
          toolbarCount: commands.length,
          toolbars: commands.map(rect),
          tableTop: table ? rect(table).y : null,
          tableRows: rows.length,
          visibleTableRows: rows.filter((row) => {
            const r = row.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight;
          }).length,
          columns,
          unlabelledButtonCandidates: unlabelled,
          focused: document.activeElement?.getAttribute("aria-label"),
          cumulativeScriptRequests: js.length,
          cumulativeScriptEncodedBytes: js.reduce((total, item) => total + item.encodedBodySize, 0),
          firstContentfulPaintMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
          localScrollAreas: all(main, "*")
            .filter((el) => el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX))
            .slice(0, 12)
            .map((el) => ({ className: el.className, width: el.clientWidth, content: el.scrollWidth })),
        };
      },
      role === "widths" && (view === "dashboard" || view === "dark-dashboard"),
    );
    if (geometry.chartResize) {
      const { stableFrames, charts } = geometry.chartResize;
      expect(stableFrames, file + " unsettled canvas sizes " + JSON.stringify(charts)).toBe(2);
    }
    await page.screenshot({ path: info.outputPath(file), animations: "disabled" });
    evidence.push({
      role,
      view,
      label,
      file,
      ...size,
      elapsedMs,
      requests: [...requests],
      serverErrors: [...serverErrors],
      ...geometry,
    });
    expect.soft(geometry.documentOverflow, file + " document overflow").toBeLessThanOrEqual(1);
    expect.soft(geometry.workspaceOverflow, file + " main overflow").toBeLessThanOrEqual(1);
    // A fixed action column can cover the values while the document itself fits.
    // Compare the new desktop layout with the original layout using the same probe.
    const essential: Record<string, string[]> = {
      "billing-quantity-saved": [
        "月份",
        "房间",
        "项目负责人",
        "实验负责人",
        "IACUC",
        "到期日",
        "登记人员",
        "更新时间",
        "状态",
      ],
      "billing-settlement": ["IACUC", "金额", "结算状态", "登记人员"],
      "workflow-center": ["费用类型", "结算月份", "结算金额", "结算单", "报销单", "状态"],
      "technical-service-saved": ["金额（元）", "状态"],
      "intake-batches": [
        "日期",
        "房间",
        "采购单号",
        "批次编号",
        "项目负责人",
        "实验负责人",
        "品系",
        "数量",
        "购买单位",
        "状态",
      ],
      "reception-list": ["采购单号", "批次编号", "实验负责人", "品系", "数量", "购买单位", "合格证状态"],
    };
    if (geometry.desktopNavigation && size.width >= 1280 && essential[view]) {
      const action = geometry.columns.find((column) => column.name === "操作");
      expect.soft(action, file + " actions").toBeDefined();
      const status = view === "workflow-center" ? geometry.columns.find((column) => column.name === "状态") : undefined;
      for (const label of essential[view]) {
        const column = geometry.columns.find((item) => item.name.trim() === label);
        expect.soft(column, file + " " + label).toBeDefined();
        const boundary = status && column !== status ? status : action;
        if (column && boundary)
          expect.soft(column.x + column.width, file + " " + label).toBeLessThanOrEqual(boundary.x + 1);
      }
    }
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

// Warm scrolling and selection latency are isolated from screenshot I/O and navigation.
export async function measureDesktopList(page: Page, info: TestInfo) {
  const list = page.locator(".quantity-saved-panel").first();
  const rows = list.locator("tr.ant-table-row");
  await expect(rows).toHaveCount(20);
  await expect(list.getByText("Z2099125", { exact: true }).first()).toBeVisible();
  await settled(page);
  const first = await measureScroll(list);
  const samples = [];
  for (let i = 0; i < 5; i++) samples.push(await measureScroll(list));
  expect.soft(samples.every((sample) => sample.distance > 0)).toBe(true);
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(request.method() + " " + path);
  });
  const openStart = Date.now();
  await page.getByRole("button", { name: "筛选IACUC", exact: true }).first().click();
  const panel = page.locator(".table-filter-panel:visible");
  const option = panel.getByRole("checkbox", { name: /Z2099125/ });
  await expect(option).toBeEnabled();
  await settled(page);
  const openMs = Date.now() - openStart;
  const applyStart = Date.now();
  await option.click();
  await expect(option).toBeChecked();
  await panel.getByRole("button", { name: "完成", exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Z2099125");
  await settled(page);
  const applyMs = Date.now() - applyStart;
  writeFileSync(
    info.outputPath("desktop-performance.json"),
    JSON.stringify({ first, samples, openMs, applyMs, requests }, null, 2),
  );
}
