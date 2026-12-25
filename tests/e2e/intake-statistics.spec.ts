import { resolve } from "node:path";
import type { Page } from "@playwright/test";

import type { IntakeBatch, IntakeStatisticsBatch } from "../../src/contracts/intake";
import { expect, openNavigationEntry, test } from "./fixtures";

function sampleRows(): IntakeBatch[] {
  return Array.from({ length: 22 }, (_, index) => ({
    rawMessage: "统计验收",
    purchaseOrderNo: "",
    supplier: "验收供应商",
    species: "mouse",
    strainRaw: "BALB/c",
    strainStandard: "BALB/c",
    sex: "雌性/雄性",
    roomMatched: true,
    husbandryDays: 30,
    endDate: "2026-11-09",
    project: "统计验收项目",
    receiverName: "验收",
    vetPhone: "",
    notes: "",
    suggestedAnimalsPerCage: 5,
    suggestedCardCount: 2,
    confirmedCardCount: 0,
    remainingCardCount: 2,
    receipts: [],
    cards: [],
    updatedAt: "2026-10-26T00:00:00Z",
    id: `statistics-${index}`,
    batchNo: `STAT-${index}`,
    iacuc: `Z2099${String(index).padStart(3, "0")}`,
    intakeDate: [5, 21].includes(index) ? "2026-10-11" : "2026-10-10",
    roomName: [2, 3].includes(index) ? "8015" : "8014",
    finalCardCount: ({ 0: 10, 1: 5, 2: 6, 3: 4, 5: 3, 20: 2 } as Record<number, number>)[index] || 50,
    intakePurpose: [4, 21].includes(index) ? "direct_sampling" : "housing",
    quantity: index === 21 ? 4 : 8,
    pi: "批次旧项目负责人",
    owner: "批次实验负责人",
    status: index === 1 ? "printed" : "pending_print",
  }));
}

async function prepare(page: Page, rows = sampleRows()) {
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBeTruthy();
  const snapshots = new Map(
    rows.map(
      (
        { id, batchNo, intakeDate, roomName, intakePurpose, quantity, finalCardCount, iacuc, strainStandard },
        index,
      ) => {
        const pi = [2, 5, 20].includes(index) ? "负责人乙" : [3, 21].includes(index) ? "负责人丙" : "负责人甲";
        const snapshot: IntakeStatisticsBatch = {
          id,
          batchNo,
          intakeDate,
          roomName,
          intakePurpose: intakePurpose || "housing",
          quantity,
          finalCardCount,
          reporting: iacuc
            ? { iacuc, pi, strain: strainStandard }
            : { iacuc, pi: "", strain: strainStandard, issue: "IACUC 未填写" },
        };
        return [id, snapshot];
      },
    ),
  );
  await page.route("**/api/intake-batches?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset") || 0);
    const limit = Number(params.get("limit") || 20);
    return route.fulfill({
      json: {
        items: rows.slice(offset, offset + limit),
        page: { total: rows.length, offset, limit, hasMore: offset + limit < rows.length },
      },
    });
  });
  await page.route("**/api/intake-batches/statistics-data", (route) => {
    const { ids, expectedVersions } = route.request().postDataJSON() as {
      ids: string[];
      expectedVersions: Record<string, string>;
    };
    for (const id of ids) expect(expectedVersions[id]).toEqual(rows.find((row) => row.id === id)?.updatedAt);
    return route.fulfill({ json: { items: ids.map((id) => snapshots.get(id)) } });
  });
  await page.goto("/app");
  await openNavigationEntry(page, "笼卡管理", "待接收批次");
  return rows;
}

test("intake list reports real selection and loading while retaining rows across a failed page read", async ({
  page,
}) => {
  const rows = await prepare(page);
  const list = page.getByRole("region", { name: "待接收批次列表" });
  const all = list.getByRole("checkbox", { name: "全选筛选结果" });
  const first = list.getByRole("checkbox", { name: "选择 STAT-0" });
  const second = list.getByRole("checkbox", { name: "选择 STAT-1", exact: true });
  const toolbar = page.getByRole("group", { name: "待接收批次批量操作" });
  await expect(list.locator("tbody tr[data-row-key]")).toHaveCount(20);
  await first.check();

  let releaseSelection: () => void = () => {};
  const selectionRead = new Promise<void>((resolve) => {
    releaseSelection = resolve;
  });
  let releaseSecondPage: () => void = () => {};
  const secondPageRead = new Promise<void>((resolve) => {
    releaseSecondPage = resolve;
  });
  let failSecondPage = true;
  await page.route("**/api/intake-batches?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("limit") === "100") await selectionRead;
    if (params.get("offset") === "20" && failSecondPage) {
      await secondPageRead;
      return route.fulfill({ status: 503, json: { error: "第二页暂不可用" } });
    }
    return route.fallback();
  });

  try {
    await all.click();
    await expect(toolbar).toContainText(`正在选择全部 ${rows.length} 条`);
    await expect(toolbar).toContainText("已选 1 项");
    await expect(all).toBeDisabled();
    await expect(all).not.toBeChecked();
    await expect(first).toBeChecked();
    await expect(second).not.toBeChecked();
    releaseSelection();
    await expect(all).toBeChecked();
    await expect(second).toBeChecked();
    await expect(toolbar).toContainText(`已选 ${rows.length} 项`);

    await page.locator(".ant-pagination-next").click();
    await expect(list).toHaveAttribute("aria-busy", "true");
    await expect(list.getByText("正在更新，暂显示上次结果", { exact: true })).toBeVisible();
    await expect(first).toBeChecked();
    releaseSecondPage();

    const failure = page.getByRole("alert").filter({ hasText: "待接收批次更新失败" });
    await expect(failure).toBeVisible();
    await expect(list).toHaveAttribute("aria-busy", "false");
    await expect(list.getByText("正在更新，暂显示上次结果", { exact: true })).toBeHidden();
    await expect(first).toBeChecked();
    await expect(first).toBeDisabled();
    await expect(toolbar).toContainText(`已选 ${rows.length} 项`);

    failSecondPage = false;
    await failure.getByRole("button", { name: "重新加载", exact: true }).click();
    await expect(list.getByRole("checkbox", { name: "选择 STAT-20", exact: true })).toBeChecked();
    await expect(list).toHaveAttribute("aria-busy", "false");
    await expect(failure).toBeHidden();
  } finally {
    releaseSelection();
    releaseSecondPage();
  }
});

test("statistics includes cross-page selection and copies a next-week housing brief by IACUC and strain", async ({
  page,
}, info) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const rows = sampleRows();
  rows[1] = { ...rows[1], iacuc: rows[0].iacuc };
  await prepare(page, rows);
  const trigger = page.getByRole("button", { name: "统计", exact: true });
  await expect(trigger).toHaveCount(0);
  const select = (index: number) =>
    page
      .locator(`tr[data-row-key="${rows[index].id}"]`)
      .getByRole("checkbox", { name: `选择 STAT-${index}`, exact: true })
      .check();
  for (const index of [0, 1, 2, 3, 4, 5]) await select(index);
  await page.locator(".ant-pagination-next").click();
  for (const index of [20, 21]) await select(index);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "接收批次统计", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "复制接收简报", exact: true })).toBeEnabled();
  await expect(dialog.locator(".intake-statistics-metric").nth(0)).toContainText("30");
  await expect(dialog.locator(".intake-statistics-metric").nth(1)).toContainText("8");
  await expect(dialog.locator(".intake-statistics-metric").nth(2)).toContainText("12");
  const comparison = dialog.getByRole("button", { name: "按饲养间比较" });
  await comparison.click();
  const roomCages = dialog.getByRole("list", { name: "各饲养间饲养笼数" });
  await expect(roomCages.getByRole("listitem").filter({ hasText: "8014" })).toContainText("20 笼");
  // The totals and metric selector are usable while the chart loads on demand.
  const chart = dialog.locator(".intake-room-comparison-chart");
  await expect(chart).toBeVisible();
  await dialog.getByText("动物数", { exact: true }).click();
  const roomAnimals = dialog.getByRole("list", { name: "各饲养间饲养动物数" });
  await expect(roomAnimals.getByRole("listitem").filter({ hasText: "8014" })).toContainText("32 只");
  await expect(roomAnimals).not.toContainText("直接取材");
  const canvas = chart.locator("canvas");
  await expect(canvas).toBeVisible();
  await dialog.getByText("笼数", { exact: true }).click();
  await expect(roomCages.getByRole("listitem").filter({ hasText: "8014" })).toContainText("20 笼");
  await expect(canvas).toBeVisible();
  await comparison.click();
  const firstRoom = dialog.getByRole("region", { name: "2026年10月10日 8014", exact: true });
  await expect(firstRoom).toContainText("17 笼");
  await expect(firstRoom.locator("li")).toHaveCount(2);
  await expect(firstRoom.locator("li").filter({ hasText: "负责人甲" })).toContainText("15 笼");
  await expect(dialog).not.toContainText("批次旧项目负责人");
  await dialog.getByRole("button", { name: "复制接收简报", exact: true }).click();
  await expect(page.getByText("接收简报已复制", { exact: true })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await info.attach("reception-briefing", { body: text, contentType: "text/plain;charset=utf-8" });
  await dialog.screenshot({ path: info.outputPath("reception-briefing-copy.png"), animations: "disabled" });
  expect(text).toContain("饲养间接收简报");
  expect(text).toContain("饲养合计：共 48 只，30 笼");
  expect(text).toContain("预计转入：2026年10月12日");
  expect(text).toContain("8014 饲养间　共 32 只，20 笼");
  expect(text).toContain("- 负责人甲　共 16 只，15 笼");
  expect(text).toContain("  · 伦理 Z2099000｜品系 BALB/c　共 16 只，15 笼");
  expect(text.match(/伦理 Z2099000｜品系 BALB\/c/g)).toHaveLength(1);
  expect(text).toContain("直接取材");
  expect(text).toContain("不转入饲养间");
  expect(text).toContain("2026年10月10日");
  expect(text).toContain("2026年10月11日");
  expect(text).not.toMatch(/\d+\s*批/);
  expect(text).not.toContain("已选");
  expect(text).not.toContain("\t");
  expect(text).not.toContain("批次旧项目负责人");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByText("已选 8 项", { exact: true })).toBeVisible();
});

test("statistics prevents copying during a failed snapshot read and preserves unresolved records after retry", async ({
  page,
}) => {
  const rows = sampleRows().slice(0, 3);
  rows[0] = { ...rows[0], intakeDate: "", roomName: "", finalCardCount: 0, iacuc: "" };
  await prepare(page, rows);
  let fail = true;
  await page.route("**/api/intake-batches/statistics-data", async (route) => {
    if (fail) await route.fulfill({ status: 503, json: { error: "项目汇总表暂时不可用" } });
    else await route.fallback();
  });
  for (const index of [0, 1, 2]) await page.getByRole("checkbox", { name: `选择 STAT-${index}`, exact: true }).check();
  await page.getByRole("button", { name: "统计", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "接收批次统计", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("无法读取接收统计数据");
  await expect(dialog.getByRole("button", { name: "复制接收简报", exact: true })).toBeDisabled();
  fail = false;
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByText("有 1 批信息待确认", { exact: true })).toBeVisible();
  await expect(dialog).toContainText("接收日期待确认");
  await expect(dialog).toContainText("另有 1 批笼数待确认");
  await expect(dialog).not.toContainText("批次旧项目负责人");
  await dialog.getByText("查看待确认明细（1 批）", { exact: true }).click();
  await expect(dialog).toContainText("IACUC 未填写");
  await expect(dialog).toContainText("最终笼卡张数未确定，笼数待确认");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    document.execCommand = () => false;
  });
  await dialog.getByRole("button", { name: "复制接收简报", exact: true }).click();
  await expect(page.getByText("复制失败，请允许浏览器访问剪贴板后重试。", { exact: true })).toBeVisible();
});

test("statistics report keeps totals and actions readable across themes and four viewport sizes", async ({
  page,
}, testInfo) => {
  const rows = sampleRows().slice(0, 6);
  await prepare(page, rows);
  for (let index = 0; index < rows.length; index++)
    await page.getByRole("checkbox", { name: `选择 STAT-${index}`, exact: true }).check();
  await page.getByRole("button", { name: "统计", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "接收批次统计", exact: true });
  const copy = dialog.getByRole("button", { name: "复制接收简报", exact: true });
  await expect(copy).toBeEnabled();
  const evidence: unknown[] = [];
  for (const [width, height, scheme] of [
    [1440, 1000, "light"],
    [1180, 820, "dark"],
    [760, 900, "light"],
    [844, 390, "dark"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await expect(copy).toBeInViewport();
    const help = dialog.getByRole("button", { name: "接收批次统计说明", exact: true });
    await expect(help).toBeInViewport();
    if (width === 760) {
      await expect(help).toHaveCSS("width", "44px");
      await help.click();
      await expect(help).toHaveAttribute("aria-expanded", "true");
      await help.press("Escape");
      await expect(help).toHaveAttribute("aria-expanded", "false");
      await expect(dialog).toBeVisible();
    }
    const data = await dialog.evaluate((element) => {
      const body = element.querySelector<HTMLElement>(".intake-statistics")!;
      const overview = element.querySelector<HTMLElement>(".intake-statistics-overview")!;
      const style = getComputedStyle(overview);
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        bottom: box.bottom,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        overflow: body.scrollWidth > body.clientWidth,
        columns: style.gridTemplateColumns,
        gap: style.gap,
        minWidth: style.minWidth,
        position: style.position,
        zIndex: style.zIndex,
        display: style.display,
      };
    });
    expect(data.left).toBeGreaterThanOrEqual(0);
    expect(data.right).toBeLessThanOrEqual(width);
    expect(data.overflow).toBe(false);
    evidence.push({ width, height, scheme, ...data });
    const screenshot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`statistics-${width}-${scheme}`, { body: screenshot, contentType: "image/png" });
    if (process.env.CAGELEDGER_E2E_OUTPUT_DIR)
      await page.screenshot({
        path: resolve(process.env.CAGELEDGER_E2E_OUTPUT_DIR, `statistics-${width}-${scheme}.png`),
        fullPage: true,
      });
  }
  await testInfo.attach("layout-evidence", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
});

test("selected intake toolbar stays above fixed columns during vertical and horizontal scrolling", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepare(page);
  await page.getByRole("checkbox", { name: "选择 STAT-0", exact: true }).check();
  const toolbar = page.getByRole("group", { name: "待接收批次批量操作", exact: true });
  await expect(toolbar).toHaveAttribute("data-sticky", "true");
  await page.mouse.move(800, 550);
  await page.mouse.wheel(0, 350);
  await expect.poll(() => toolbar.evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(40);
  const table = page.locator(".intake-batch-table .ant-table-content");
  await table.hover();
  await page.mouse.wheel(300, 0);
  await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  const layers = await toolbar.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const fixed = document.querySelector(".intake-batch-table tr[data-row-key] td:first-child")!;
    return {
      toolbarZ: Number(getComputedStyle(element).zIndex),
      fixedZ: Number(getComputedStyle(fixed).zIndex),
      covered: [rect.top + 18, rect.bottom - 18].map((y) => ({
        y,
        isToolbar: element.contains(document.elementFromPoint(rect.left + 48, y)),
      })),
    };
  });
  expect(layers.toolbarZ).toBeGreaterThan(layers.fixedZ);
  expect(layers.covered.every((point) => point.isToolbar)).toBe(true);
  await info.attach("sticky-layering", { body: JSON.stringify(layers), contentType: "application/json" });
  await toolbar.getByRole("button", { name: "统计", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "接收批次统计", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "复制接收简报", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(toolbar.getByRole("button", { name: "统计", exact: true })).toBeFocused();
});
