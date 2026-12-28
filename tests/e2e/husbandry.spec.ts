import { writeFile } from "node:fs/promises";
import { compatibilityCase } from "./compatibilityCases";
import type { MonthlyCages } from "../../src/contracts/husbandry";
import { expect, openNavigationEntry, quantityPaperPhoto, seedTestInfrastructure, test } from "./fixtures";

const monthlyTrend = "monthly cage trends and PI shares follow the selected quantity sheets";
test(monthlyTrend, compatibilityCase("monthly-cages"), async ({ page }, info) => {
  test.setTimeout(125000);
  const api = page.request;
  await page.clock.setFixedTime(new Date(2026, 10, 24, 11));
  await page.setViewportSize({ width: 1440, height: 970 });
  await expect(await api.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).toBeOK();
  expect((await (await api.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  await seedTestInfrastructure(api);
  const tag = "report-study-" + Date.now();
  const saved: string[] = [];
  const added: string[] = [];
  const pi = "运行示例甲组";
  const ref = "Z2026731";
  const rooms = [
    { name: "8014", id: "room-e2e-8014", pi, iacuc: ref, base: 36 },
    { name: "8031", id: tag + "-2", pi: "运行示例乙组", iacuc: "Z2026732", base: 24 },
    { name: "8032", id: tag + "-3", pi: "运行示例丙组", iacuc: "Z2026733", base: 18 },
    { name: "8033", id: tag + "-4", pi: "运行示例丁组、运行示例戊组、联合平台测试负责人", iacuc: "Z2026734", base: 13 },
    { name: "岛区 201", id: tag + "-5", pi: "运行示例己组", iacuc: "Z2026735", base: 8 },
  ];
  try {
    for (const [i, room] of rooms.entries()) {
      const island = i === 4;
      if (i > 0) {
        const created = await api.post("/api/rooms", {
          data: {
            item: {
              id: room.id,
              name: room.name,
              roomManager: "测试管理员",
              area: "E2E",
              facility: island ? "bioisland" : "zhujiang",
              defaultSpecies: island ? "rabbit" : "mouse",
              defaultBillingItem: island ? "rabbit" : "mouse_standard",
            },
          },
        });
        expect(created.ok(), await created.text()).toBeTruthy();
        added.push(room.id);
      }
      for (const month of ["2026-09", "2026-10"]) {
        const prior = month.endsWith("09");
        const size = 4;
        const split = !prior && i === 0;
        const opening = room.base - (prior ? 3 : split ? 10 : 0);
        const rows = [
          { date: month + "-01", animalCount: opening * size, cageCount: opening },
          ...(!prior
            ? [
                { date: month + "-0" + (i + 2), cageCount: opening + 3, addedCount: 3 * size, addedType: "购入" },
                { date: month + "-1" + (i + 2), cageCount: opening + 5, addedCount: 2 * size, addedType: "分笼" },
                { date: month + "-2" + (i + 1), cageCount: opening + 2, removedCount: 3 * size, removedType: "取材" },
                { date: month + "-28", cageCount: opening + 1, removedCount: size, removedType: "死亡" },
              ]
            : []),
        ];
        const sheet = {
          id: tag + "-" + i + "-" + month,
          month,
          iacuc: room.iacuc,
          pi: room.pi,
          roomId: room.id,
          roomName: room.name,
          billingUnit: island ? "animal_day" : "cage_day",
          animalDetailEnabled: true,
          rows,
        };
        const sheets = [sheet];
        if (split) {
          sheets.push({
            ...sheet,
            id: sheet.id + "-second",
            iacuc: "Z2026736",
            rows: [{ date: month + "-01", animalCount: 10 * size, cageCount: 10 }],
          });
        }
        for (const item of sheets) {
          const response = await api.post("/api/quantity-sheets", {
            multipart: { payload: JSON.stringify({ sheet: item }), file: quantityPaperPhoto("sample.png") },
          });
          expect(response.ok(), await response.text()).toBeTruthy();
          saved.push((await response.json()).item.id);
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      const sheet = {
        id: tag + "-search-" + i,
        month: "2026-09",
        pi: "检索示例" + i,
        iacuc: "Z202674" + i,
        roomName: rooms[0].name,
        roomId: rooms[0].id,
        billingUnit: "cage_day",
        animalDetailEnabled: true,
        rows: [
          { date: "2026-09-01", cageCount: 1, animalCount: 4 },
          { date: "2026-09-16", cageCount: 0, animalCount: 0 },
        ],
      };
      const result = await api.post("/api/quantity-sheets", {
        multipart: { payload: JSON.stringify({ sheet }), file: quantityPaperPhoto("sample.png") },
      });
      expect(result.ok(), await result.text()).toBeTruthy();
      saved.push((await result.json()).item.id);
    }
    await page.goto("/app");
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/husbandry/report",
      async (route) => {
        await barrier;
        await route.continue();
      },
      { times: 1 },
    );
    const reportRequest = page.waitForResponse((r) => r.url().endsWith("/api/husbandry/report"));
    await openNavigationEntry(page, "饲养费管理", "饲养运行报表");
    const region = page.getByRole("region", { name: "饲养运行报表工作区" });
    const download = region.getByRole("button", { name: "导出 Excel" });
    try {
      await expect(download).toBeDisabled();
      await expect(region.getByLabel("加载饲养运行报表")).toBeVisible();
      await page.screenshot({ path: info.outputPath("report-loading.png") });
    } finally {
      release();
    }
    const report: MonthlyCages = await (await reportRequest).json();
    expect(report).toMatchObject({ period: "2026-10", sheetCount: 6, closing: 104, cageDays: 3514, recordedDays: 31 });
    expect(report.days[0]).toBe(99);
    expect(report.principals[0]).toMatchObject({ pi, average: 39, closing: 37, cageDays: 1209, share: 1209 / 3514 });
    await expect(download).toBeEnabled();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113", "104"]);
    const primary = region.getByRole("button", { name: "查看" + pi + "的在养趋势" });
    const firstRow = region.getByRole("row").filter({ hasText: pi });
    await expect(firstRow).toContainText("34.4%");
    const plots = region.locator(".husbandry-trend");
    await expect(plots.locator("canvas")).toHaveCount(1);
    const samples = [];
    for (const [width, height] of [
      [1366, 900],
      [1180, 850],
      [760, 970],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      const regionWidth = await region.evaluate((el) => el.clientWidth);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect
        .poll(() => plots.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length))
        .toBe(regionWidth >= 760 ? 2 : 1);
      await expect
        .poll(() =>
          plots.locator("canvas").evaluateAll((els) =>
            els.every((c) => {
              const box = c.getBoundingClientRect();
              return box.width > 200 && box.right <= window.innerWidth && box.left >= 0;
            }),
          ),
        )
        .toBe(true);
      const layout = await region
        .locator(".husbandry-metrics, .husbandry-trend, .husbandry-filters")
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const style = getComputedStyle(node);
            return {
              className: node.className,
              display: style.display,
              columns: style.gridTemplateColumns,
              minWidth: style.minWidth,
              gap: style.gap,
              position: style.position,
              zIndex: style.zIndex,
              width: node.clientWidth,
              overflow: node.scrollWidth - node.clientWidth,
            };
          }),
        );
      expect(
        layout.every((row) => row.display === "grid" && row.overflow <= 1),
        JSON.stringify(layout),
      ).toBe(true);
      const columns = await region.getByRole("columnheader").evaluateAll((headers) =>
        headers.map((header) => {
          const { left, right } = header.getBoundingClientRect();
          return { left, right, overflow: header.scrollWidth - header.clientWidth };
        }),
      );
      expect(columns).toHaveLength(4);
      expect(
        columns.every((c) => c.left >= 0 && c.right <= width && c.overflow <= 1),
        JSON.stringify(columns),
      ).toBe(true);
      samples.push({ width, height, layout, columns });
      await page.screenshot({ path: info.outputPath("husbandry-overview-" + width + ".png"), fullPage: true });
      if (width === 390) {
        const longName = region.getByRole("button", { name: "查看" + rooms[3].pi + "的在养趋势" });
        await longName.scrollIntoViewIfNeeded();
        await expect(longName).toBeInViewport();
        await expect(longName).toBeInViewport({ ratio: 1 });
        await expect(firstRow.getByRole("cell").last()).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: info.outputPath("husbandry-people-mobile.png") });
        await longName.click();
        await expect(region.getByRole("region", { name: rooms[3].pi + "的每日在养趋势" })).toBeInViewport();
        await expect(region.getByRole("row").filter({ hasText: rooms[3].iacuc })).toContainText("100.0%");
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await region.getByRole("button", { name: "返回总趋势" }).click();
        await primary.click();
        await expect(region.getByRole("region", { name: pi + "的每日在养趋势" })).toBeInViewport();
        await expect(region.getByRole("columnheader", { name: "伦理编号" })).toBeVisible();
        await page.screenshot({ path: info.outputPath("husbandry-protocols-mobile.png"), fullPage: true });
        await region.getByRole("button", { name: "返回总趋势" }).click();
      }
    }
    await writeFile(info.outputPath("husbandry-layout.json"), JSON.stringify(samples, null, 2));
    await page.setViewportSize({ width: 1366, height: 900 });
    await primary.focus();
    await expect(primary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(region.getByRole("region", { name: pi + "的每日在养趋势" })).toContainText("31日 37 笼");
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["39", "37"]);
    await expect(firstRow).toHaveCount(0);
    await expect(region.getByText("伦理用笼情况", { exact: true })).toBeVisible();
    await expect(region.getByRole("cell")).toHaveText([ref, "29", "27", "74.4%", "Z2026736", "10", "10", "25.6%"]);
    await page.screenshot({ path: info.outputPath("husbandry-protocols.png"), fullPage: true });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.screenshot({ path: info.outputPath("husbandry-principal.png") });
    await region.getByRole("button", { name: "返回总趋势" }).click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113", "104"]);
    await expect(firstRow).toContainText("34.4%");
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    async function choose(name: string, label: string) {
      const response = page.waitForResponse((r) => r.url().endsWith("/api/husbandry/report"));
      const control = region.getByRole("combobox", { name, exact: true });
      await control.click();
      await page.locator(".ant-select-dropdown:visible").getByText(label, { exact: true }).click();
      await page.keyboard.press("Escape");
      const data: MonthlyCages = await (await response).json();
      await expect(download).toBeEnabled();
      return data;
    }
    expect((await choose("设施", "生物岛")).closing).toBe(9);
    await expect(region.getByRole("row").filter({ hasText: rooms[4].pi })).toContainText("100.0%");
    expect((await choose("设施", "珠江新城")).closing).toBe(104);
    expect((await choose("饲养间", "生物岛 · 岛区 201")).closing).toBe(9);
    const combined = await choose("饲养间", "珠江新城 · 8014");
    expect(combined.principals.map((row) => row.pi)).toEqual([pi, rooms[4].pi]);
    await expect(region.locator(".husbandry-metrics strong").last()).toHaveText("46");
    await page.screenshot({ path: info.outputPath("husbandry-combined.png") });
    expect((await choose("设施", "珠江新城")).closing).toBe(9);
    await region.getByRole("button", { name: "重置筛选" }).click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113", "104"]);
    await choose("设施", "生物岛");
    const month = region.getByLabel("报表月份", { exact: true });
    await month.fill("2026-09");
    await month.press("Enter");
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["87", "84"]);
    const search = region.getByLabel("搜索项目负责人", { exact: true });
    await search.fill("检索示例5");
    const cleared = region.getByRole("row").filter({ hasText: "检索示例5" });
    await expect(cleared.getByRole("cell")).toHaveText(["检索示例5", "1", "0", "0.6%"]);
    await expect(primary).toHaveCount(0);
    await cleared.getByRole("button").click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["1", "0"]);
    await expect(region.getByRole("region", { name: "检索示例5的每日在养趋势" })).toContainText("16日 0 笼");
    await expect(region.getByRole("cell")).toHaveText(["Z2026745", "1", "0", "100.0%"]);
    await region.getByRole("button", { name: "返回总趋势" }).click();
    await expect(search).toHaveValue("检索示例5");
    await search.fill("");
    await expect(primary).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await search.fill("检索示例2");
    await expect(region.getByRole("row").filter({ hasText: "检索示例2" })).toContainText("0.6%");
    await expect(primary).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("husbandry-search-mobile.png") });
  } finally {
    for (const id of saved.reverse()) await api.delete("/api/quantity-sheets/" + id);
    for (const id of added) await api.delete("/api/rooms/" + id);
  }
});
