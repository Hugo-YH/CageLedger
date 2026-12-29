import { writeFile } from "node:fs/promises";
import { compatibilityCase } from "./compatibilityCases";
import type { MonthlyCages } from "../../src/contracts/husbandry";
import { expect, openNavigationEntry, quantityPaperPhoto, seedTestInfrastructure, test } from "./fixtures";

const monthlyTrend = "monthly cage trends and PI shares follow the selected quantity sheets";
test(monthlyTrend, compatibilityCase("monthly-cages"), async ({ page }, info) => {
  test.setTimeout(125000);
  const api = page.request;
  // Pin the reporting month but let G2 measure elapsed time between tooltip interactions.
  await page.clock.install({ time: new Date(2026, 10, 24, 11) });
  await page.setViewportSize({ width: 1440, height: 970 });
  await expect(await api.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).toBeOK();
  expect((await (await api.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  await seedTestInfrastructure(api);
  const tag = "report-study-" + Date.now();
  const saved: string[] = [];
  const added: string[] = [];
  const pi = "运行示例甲组";
  const owner = "周明、李晓";
  const ref = "Z2026731";
  const rooms = [
    { name: "8014", id: "room-e2e-8014", pi, iacuc: ref, base: 36 },
    { name: "8105", id: tag + "-2", pi: "运行示例乙组", iacuc: "Z2026732", base: 24 },
    { name: "8104", id: tag + "-3", pi: "运行示例丙组", iacuc: "Z2026733", base: 18 },
    { name: "8103", id: tag + "-4", pi: "运行示例丁组、运行示例戊组、联合平台测试负责人", iacuc: "Z2026734", base: 13 },
    { name: "饲养间1", id: tag + "-5", pi: "运行示例己组", iacuc: "Z2026735", base: 8 },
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
              area: i <= 2 ? "保种区" : "实验区",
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
        const movement = (addedCount: number, removedCount: number) => ({
          date: month + "-16",
          addedCount,
          addedType: "购入",
          removedCount,
          removedType: "取材",
        });
        const rows = [
          { date: month + "-01", animalCount: opening * size, cageCount: opening },
          ...(!prior
            ? [
                { date: month + "-0" + (i + 2), cageCount: opening + 3, addedCount: 3 * size, addedType: "购入" },
                { date: month + "-1" + (i + 2), cageCount: opening + 5, addedCount: 2 * size, addedType: "分笼" },
                ...(split ? [movement(6, 4)] : []),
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
          owner: i === 0 ? owner : "陈澄",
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
            owner: "王悦",
            rows: [{ date: month + "-01", animalCount: 10 * size, cageCount: 10 }, movement(5, 3)],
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
    // The sidebar mounts before the initial dashboard. Let its layout settle before expanding a submenu.
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await expect(page.getByRole("status", { name: "业务工作区正在加载" })).toBeHidden();
    await expect(page.getByRole("combobox", { name: "选择统计月份", exact: true })).toBeVisible();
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
    await openNavigationEntry(page, "饲养管理", "饲养运行数据");
    const region = page.getByRole("region", { name: "饲养运行数据工作区" });
    const download = region.getByRole("button", { name: "导出 Excel" });
    try {
      await expect(download).toBeDisabled();
      await expect(region.getByLabel("加载饲养运行数据")).toBeVisible();
      await page.screenshot({ path: info.outputPath("report-loading.png") });
    } finally {
      release();
    }
    const report: MonthlyCages = await (await reportRequest).json();
    expect(report).toMatchObject({ period: "2026-10", sheetCount: 6, closing: 104, cageDays: 3514, recordedDays: 31 });
    expect(report.days[0]).toBe(99);
    expect([report.added[15], report.removed[15]]).toEqual([19, 7]);
    const metrics = region.locator(".husbandry-metrics strong");
    const total = ["99", "113", "104", "↑111", "↓87"];
    const personal = ["36", "39", "37", "↑31", "↓23"];
    const single = ["26", "29", "27", "↑26", "↓20"];
    expect(report.principals[0]).toMatchObject({ pi, average: 39, closing: 37, cageDays: 1209, share: 1209 / 3514 });
    await expect(download).toBeEnabled();
    await expect(metrics).toHaveText(total);
    const primary = region.getByRole("button", { name: "查看" + pi + "的在养趋势" });
    const protocol = region.getByRole("button", { name: "查看" + ref + "的在养趋势" });
    const protocolTrend = region.getByRole("region", { name: pi + " · " + ref + "的每日在养趋势" });
    const switcher = region.getByRole("combobox", { name: "切换伦理编号" });
    const daily = region.locator(".husbandry-daily");
    const firstRow = region.getByRole("row").filter({ hasText: pi });
    await expect(firstRow).toContainText("34.4%");
    await expect(firstRow.locator(".husbandry-room")).toHaveText(["8014（37笼）"]);
    const plots = region.locator(".husbandry-trend");
    await expect(plots.locator("canvas")).toHaveCount(1);
    await expect(region.locator(".husbandry-legend")).toContainText("新增动物减少动物");
    await expect(plots).toContainText("16日新增 19 只，减少 7 只");
    await expect(firstRow.locator(".husbandry-comparison")).toHaveText([/\+1$/, /\+2.8%$/]);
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
        .poll(() =>
          region
            .locator(".husbandry-metrics")
            .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length),
        )
        .toBe(regionWidth >= 760 ? 5 : 6);
      await expect
        .poll(() => plots.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length))
        .toBe(1);
      // The chart resizes asynchronously after a change in grid layout.
      await expect.poll(() => plots.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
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
      expect(columns).toHaveLength(regionWidth >= 760 ? 8 : 4);
      await expect(firstRow.locator(".husbandry-room")).toBeVisible();
      expect(
        columns.every((c) => c.left >= 0 && c.right <= width && c.overflow <= 1),
        JSON.stringify(columns),
      ).toBe(true);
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
      }
      await primary.click();
      await expect(region.getByRole("region", { name: pi + "的每日在养趋势" })).toBeInViewport();
      await expect(region.getByRole("columnheader", { name: "实验负责人" })).toBeVisible();
      await protocol.click();
      await expect(protocolTrend).toBeInViewport();
      await expect(protocolTrend).toContainText("项目负责人 " + pi);
      await expect(protocolTrend.locator(".husbandry-switch")).toContainText(ref);
      await expect(protocolTrend).toContainText("实验负责人 " + owner);
      await expect(region.getByText("伦理用笼情况", { exact: true })).toHaveCount(0);
      await expect(protocol).toHaveCount(0);
      await expect(region.locator(".husbandry-only-room")).toContainText("8014");
      await expect(region.locator(".husbandry-only-room")).toContainText("月末 27 笼");
      await expect(daily.getByRole("button", { name: /定位到/ })).toHaveCount(31);
      await expect(plots.locator("canvas")).toBeVisible();
      const details = await region
        .locator(".husbandry-cell, .husbandry-heading")
        .evaluateAll((nodes) =>
          nodes.map((el) => ({ width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth })),
        );
      expect(
        details.every((cell) => cell.overflow <= 1),
        JSON.stringify(details),
      ).toBe(true);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      samples.push({ width, height, layout, columns, details });
      await page.screenshot({ path: info.outputPath("husbandry-protocol-" + width + ".png"), fullPage: true });
      if (width === 390) {
        await region.getByLabel("切换伦理编号", { exact: true }).click();
        await page.locator(".mobile-options").getByText("Z2026736", { exact: true }).click();
        await expect(metrics).toHaveText(["10", "10", "10", "↑5", "↓3"]);
        await expect(region.locator(".husbandry-owner")).toContainText("王悦");
        await expect(daily.getByRole("row").filter({ hasText: "10/16" }).getByRole("cell")).toHaveText([
          "10/16",
          "10",
          "42",
          "5",
          "3",
        ]);
      }
      await region.getByRole("button", { name: "返回总趋势" }).click();
    }
    await writeFile(info.outputPath("husbandry-layout.json"), JSON.stringify(samples, null, 2));
    await page.setViewportSize({ width: 1366, height: 900 });
    await primary.focus();
    await expect(primary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(region.getByRole("region", { name: pi + "的每日在养趋势" })).toContainText("31日 37 笼");
    await expect(metrics).toHaveText(personal);
    await expect(plots).toContainText("16日新增 11 只，减少 7 只");
    await expect(firstRow).toHaveCount(0);
    await expect(region.getByText("伦理用笼情况", { exact: true })).toBeVisible();
    await expect(region.getByRole("cell")).toHaveText([
      ref,
      owner,
      /E2E\s*8014（27笼）/,
      "月初 26",
      "29",
      "27",
      "74.4%",
      "Z2026736",
      "王悦",
      /E2E\s*8014（10笼）/,
      "月初 10",
      "10",
      "10",
      "25.6%",
    ]);
    await page.screenshot({ path: info.outputPath("husbandry-protocols.png"), fullPage: true });
    await plots.locator("canvas").hover();
    await expect(plots.getByTitle("41 笼", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("11 只", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("7 只", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("husbandry-pi-tooltip.png") });
    await protocol.press("Enter");
    await expect(protocolTrend).toBeFocused();
    await expect(protocolTrend).toContainText("1日 26 笼，2日 29 笼");
    await expect(protocolTrend).toContainText("31日 27 笼");
    await expect(switcher).toBeEnabled();
    await expect(daily.getByRole("row").filter({ hasText: "10月16日" }).getByRole("cell")).toHaveText([
      "10月16日",
      "31",
      "126",
      "6",
      "4",
    ]);
    await expect(metrics).toHaveText(single);
    await expect(daily.getByRole("button", { name: "定位到10月16日" })).toBeVisible();
    await plots.locator("canvas").hover();
    await expect(plots.getByTitle("31 笼", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("6 只", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("4 只", { exact: true })).toBeVisible();
    await expect(protocolTrend).toContainText("16日新增 6 只，减少 4 只");
    await page.screenshot({ path: info.outputPath("husbandry-turnover-tooltip.png") });
    await expect(daily.locator(".husbandry-current")).toContainText("10月16日");
    await daily.getByRole("button", { name: "定位到10月12日" }).click();
    await expect(plots.getByText("10月12日", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("8 只", { exact: true })).toBeVisible();
    await expect(daily.locator(".husbandry-current")).toContainText("10月12日");
    await daily.getByRole("button", { name: "定位到10月21日" }).press("Enter");
    await expect(plots.getByText("10月21日", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("12 只", { exact: true })).toBeVisible();
    await expect(daily.locator(".husbandry-current")).toContainText("10月21日");
    await region.getByText("按只数", { exact: true }).click();
    await expect(plots).toContainText("16日 126 只");
    await expect(metrics).toHaveText(["104", "117", "110", "↑26", "↓20"]);
    await expect(daily.getByRole("button", { name: "定位到10月16日" })).toBeVisible();
    await plots.locator("canvas").hover();
    await expect(plots.getByTitle("126 只", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("6 只", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("4 只", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("husbandry-turnover-animals.png") });
    await switcher.click();
    const list = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
    await expect(list.getByText(rooms[1].iacuc, { exact: true })).toHaveCount(0);
    await list.getByText("Z2026736", { exact: true }).click();
    await expect(metrics).toHaveText(["40", "41", "42", "↑5", "↓3"]);
    await expect(region.locator(".husbandry-owner")).toContainText("王悦");
    await expect(region.locator(".husbandry-only-room")).toContainText("月末 10 笼");
    await region.getByText("按笼数", { exact: true }).click();
    await expect(metrics).toHaveText(["10", "10", "10", "↑5", "↓3"]);
    await expect(protocol).toHaveCount(0);
    await expect(region.locator(".husbandry-switch")).toContainText("Z2026736");
    await expect(daily.getByRole("button", { name: "定位到10月16日" })).toBeVisible();
    await plots.locator("canvas").hover();
    await expect(plots.getByTitle("10 笼", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("5 只", { exact: true })).toBeVisible();
    await expect(plots.getByTitle("3 只", { exact: true })).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.screenshot({ path: info.outputPath("husbandry-protocol-dark.png") });
    await region.getByRole("button", { name: "返回项目负责人趋势" }).click();
    await expect(metrics).toHaveText(personal);
    await expect(protocol).toBeVisible();
    await region.getByRole("button", { name: "返回总趋势" }).click();
    await expect(metrics).toHaveText(total);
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
    expect((await choose("饲养间", "生物岛 · 饲养间1")).closing).toBe(9);
    const combined = await choose("饲养间", "珠江新城 · 8014");
    expect(combined.principals.map((row) => row.pi)).toEqual([pi, rooms[4].pi]);
    await expect(metrics.nth(2)).toHaveText("46");
    await page.screenshot({ path: info.outputPath("husbandry-combined.png") });
    expect((await choose("设施", "珠江新城")).closing).toBe(9);
    await region.getByRole("button", { name: "重置筛选" }).click();
    await expect(metrics).toHaveText(total);
    await choose("设施", "生物岛");
    const month = region.getByLabel("报表月份", { exact: true });
    await month.fill("2026-09");
    await month.press("Enter");
    await expect(metrics).toHaveText(["90", "87", "84", "↑0", "↓0"]);
    const search = region.getByLabel("搜索项目负责人", { exact: true });
    await search.fill("检索示例5");
    const cleared = region.getByRole("row").filter({ hasText: "检索示例5" });
    await expect(cleared.getByRole("cell")).toHaveText([
      "检索示例5",
      /E2E\s*8014（0笼）/,
      "月初 1",
      "1",
      "0",
      "净变化 −1",
      "变化率 −100.0%",
      "0.6%",
    ]);
    await expect(primary).toHaveCount(0);
    await cleared.getByRole("button").click();
    await expect(metrics).toHaveText(["1", "1", "0", "↑0", "↓0"]);
    await expect(region.getByRole("region", { name: "检索示例5的每日在养趋势" })).toContainText("16日 0 笼");
    await expect(region.getByRole("cell")).toHaveText([
      "Z2026745",
      "—",
      /E2E\s*8014（0笼）/,
      "月初 1",
      "1",
      "0",
      "100.0%",
    ]);
    await region.getByRole("button", { name: "返回总趋势" }).click();
    await expect(search).toHaveValue("检索示例5");
    await search.fill("");
    await expect(primary).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    // The desktop input is replaced when the mobile layout mounts.
    const mobileSearch = region
      .locator('[data-ui="mobile-input-action"]')
      .getByLabel("搜索项目负责人", { exact: true });
    await mobileSearch.fill("检索示例2");
    await expect(mobileSearch).toHaveValue("检索示例2");
    await expect(region.getByRole("row").filter({ hasText: "检索示例2" })).toContainText("0.6%");
    await expect(primary).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("husbandry-search-mobile.png") });

    // A single protocol spans two rooms in one area, another area and Bio Island.
    // A last-day change distinguishes the closing count from the rounded average.
    // Both protocols use 8105. Only the principal summary should combine their balances.
    for (const [i, room] of [rooms[1], ...rooms.slice(1)].entries()) {
      const cageCount = [5, 10, 5, 3, 2][i];
      const sheet = {
        id: tag + "-areas-" + i,
        month: "2026-08",
        pi,
        owner: "易佳",
        iacuc: i ? ref : "Z2026736",
        roomName: room.name,
        roomId: room.id,
        billingUnit: i === 4 ? "animal_day" : "cage_day",
        animalDetailEnabled: true,
        rows: [
          { date: "2026-08-01", cageCount, animalCount: cageCount },
          ...(i === 1 ? [{ date: "2026-08-31", cageCount: 11, animalCount: 11 }] : []),
        ],
      };
      const response = await api.post("/api/quantity-sheets", {
        multipart: { payload: JSON.stringify({ sheet }), file: quantityPaperPhoto("sample.png") },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      saved.push((await response.json()).item.id);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    await month.fill("2026-08");
    await month.press("Enter");
    await expect(metrics).toHaveText(["25", "25", "26", "↑0", "↓0"]);
    await expect(region.getByRole("columnheader")).toHaveText([
      "项目负责人",
      "饲养间及笼数",
      "月初",
      "日均（笼）",
      "月末（笼）",
      "净变化",
      "变化率",
      "笼日占比",
    ]);
    await expect(firstRow.locator(".husbandry-area-tag")).toHaveText(["保种区", "实验区", "生物岛"]);
    await expect(firstRow.locator(".husbandry-room")).toHaveText([
      "8105（16笼）",
      "8104（5笼）",
      "8103（3笼）",
      "饲养间1（2笼）",
    ]);
    await expect(firstRow.getByRole("cell").nth(4)).toHaveText("26");
    await page.mouse.move(0, 0);
    await page.screenshot({ path: info.outputPath("principal-rooms-1366.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(region.getByRole("columnheader")).toHaveText(["项目负责人", "日均", "月末", "占比"]);
    await expect(firstRow.locator(".husbandry-room").last()).toBeVisible();
    await expect.poll(() => firstRow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await firstRow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("principal-rooms-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    await primary.click();
    const row = region.getByRole("row").filter({ hasText: ref });
    await expect(region.getByRole("columnheader", { name: "饲养间及笼数" })).toBeVisible();
    await expect(row.getByRole("cell").nth(5)).toHaveText("21");
    await expect(row.getByRole("cell").last()).toHaveText("80.0%");
    await expect(row.locator(".husbandry-area-tag")).toHaveText(["保种区", "实验区", "生物岛"]);
    await expect(row.locator(".husbandry-room")).toHaveText([
      "8105（11笼）",
      "8104（5笼）",
      "8103（3笼）",
      "饲养间1（2笼）",
    ]);
    for (const [i, color] of ["blue", "orange", "green"].entries()) {
      await expect(row.locator(".husbandry-area-tag").nth(i)).toHaveClass(new RegExp("ant-tag-" + color + "\\b"));
    }
    await page.mouse.move(0, 0);
    for (const [width, height] of [
      [1366, 900],
      [1180, 850],
      [760, 970],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          row
            .locator(".husbandry-cell, .husbandry-room, .husbandry-area")
            .evaluateAll((cells) =>
              cells.every(
                (cell) => cell.scrollWidth <= cell.clientWidth + 1 && cell.getBoundingClientRect().right <= innerWidth,
              ),
            ),
        )
        .toBe(true);
      const separated = await row
        .locator(".husbandry-area")
        .first()
        .locator(".husbandry-room")
        .evaluateAll(([a, b]) => {
          const first = a.getBoundingClientRect();
          const next = b.getBoundingClientRect();
          return next.left > first.right || next.top > first.bottom;
        });
      expect(separated).toBe(true);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("husbandry-rooms-" + width + ".png"), fullPage: true });
    }
    await protocol.click();
    await expect(region.getByText("饲养间分布", { exact: true })).toBeVisible();
    const roomDetail = region.locator(".husbandry-detail-table:not(.husbandry-daily)");
    await expect(roomDetail.locator(".husbandry-area-tag")).toHaveText(["保种区", "保种区", "实验区", "生物岛"]);
    await expect(roomDetail.getByRole("row").filter({ hasText: "8105" }).getByRole("cell")).toHaveText([
      /保种区\s*8105/,
      "10",
      "10",
      "11",
      "50.1%",
    ]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await roomDetail.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("husbandry-detail-rooms-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(roomDetail.getByRole("row").filter({ hasText: "饲养间1" }).getByRole("cell")).toHaveText([
      /生物岛\s*饲养间1/,
      "2",
      "2",
      "2",
      "10.0%",
    ]);
    await roomDetail.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("husbandry-detail-rooms-1366.png"), fullPage: true });
    await choose("饲养间", "珠江新城 · 8104");
    await expect(firstRow.locator(".husbandry-room")).toHaveText(["8104（5笼）"]);
    await primary.click();
    await expect(row.locator(".husbandry-area-tag")).toHaveText(["保种区"]);
    await expect(row.locator(".husbandry-room")).toHaveText(["8104（5笼）"]);
    await protocol.click();
    await expect(switcher).toBeDisabled();
    await expect(region.locator(".husbandry-only-room")).toContainText("8104");
    await expect(roomDetail).toHaveCount(0);
  } finally {
    for (const id of saved.reverse()) await api.delete("/api/quantity-sheets/" + id);
    for (const id of added) await api.delete("/api/rooms/" + id);
  }
});

test("single-housed animals supplement the saved preview and searchable protocol trends without rewriting rows", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const api = page.request;
  await page.clock.setFixedTime(new Date(2026, 11, 15, 11));
  await expect(await api.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).toBeOK();
  expect((await (await api.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  const room = {
    id: "single-room-" + Date.now(),
    name: "示例兔饲养间8",
    roomManager: "示例",
    facility: "zhujiang",
    defaultSpecies: "rabbit",
    defaultBillingItem: "rabbit",
  };
  const pi = "单笼示例组";
  const ids: string[] = [];
  await expect(await api.post("/api/rooms", { data: { item: room } })).toBeOK();
  try {
    // The save-time rule only applies to Bio Island. This creates genuinely blank saved counts.
    for (let i = 10; i >= 0; i--) {
      const sheet = {
        month: "2026-11",
        roomId: room.id,
        roomName: room.name,
        pi,
        owner: "示例人员" + i,
        iacuc: "S2025" + (810 + i),
        billingUnit: "animal_day",
        rows: [{ date: "2026-11-01", animalCount: i + 1 }],
      };
      const result = await api.post("/api/quantity-sheets", { data: { sheet } });
      expect(result.ok(), await result.text()).toBeTruthy();
      const { item } = await result.json();
      ids.push(item.id);
      expect(item.rows[0].cageCount).toBeNull();
    }
    await page.goto("/app");
    await openNavigationEntry(page, "饲养管理", "饲养运行数据");
    const region = page.getByRole("region", { name: "饲养运行数据工作区" });
    await expect(region.locator(".husbandry-room")).toHaveText(["示例兔饲养间8（66笼）"]);
    await region.getByRole("button", { name: "查看" + pi + "的在养趋势" }).click();
    const search = region.getByLabel("搜索伦理编号或实验负责人");
    await search.fill("示例人员0");
    await expect(region.getByRole("cell")).toHaveText([
      "S2025810",
      "示例人员0",
      /区域待核对\s*示例兔饲养间8（1笼）/,
      "月初 1",
      "1",
      "1",
      "1.5%",
    ]);
    await region.getByRole("button", { name: "查看S2025810的在养趋势" }).click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["1", "1", "1", "↑0", "↓0"]);
    await expect(region.getByRole("region", { name: pi + " · S2025810的每日在养趋势" })).toContainText("30日 1 笼");
    await page.screenshot({ path: info.outputPath("single-cage-trend.png"), animations: "disabled" });
    const select = region.getByRole("combobox", { name: "切换伦理编号" });
    await select.fill("S2025820");
    await page
      .locator(".ant-select-dropdown:visible .ant-select-item-option")
      .getByText("S2025820", { exact: true })
      .click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["11", "11", "11", "↑0", "↓0"]);
    await region.getByRole("button", { name: "返回项目负责人趋势" }).click();
    await expect(search).toHaveValue("示例人员0");
    await search.fill("s2025820");
    await expect(region.getByRole("cell").first()).toHaveText("S2025820");
    await openNavigationEntry(page, "饲养管理", "已保存数量统计表");
    await page
      .getByRole("row")
      .filter({ hasText: "S2025810" })
      .getByRole("button", { name: "预览", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: /S2025810/ });
    await expect(dialog.getByText(/按一只一笼补算/)).toBeVisible();
    await expect(dialog.getByRole("cell", { name: "1*", exact: true })).toHaveCount(30);
    await page.screenshot({ path: info.outputPath("inferred-cages.png"), animations: "disabled" });
    const detail = await (await api.get("/api/quantity-sheets/" + ids.at(-1))).json();
    expect(detail.item.rows[0].cageCount).toBeNull();
    expect(detail.inferredCages["2026-11-30"]).toBe(1);
  } finally {
    for (const id of ids) await api.delete("/api/quantity-sheets/" + id);
    await api.delete("/api/rooms/" + room.id);
  }
});
test("the room report downloads the selected month as named Excel files or a ZIP", async ({ page }, info) => {
  const api = page.request;
  await page.clock.install({ time: new Date(2026, 11, 15, 11) });
  await expect(await api.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).toBeOK();
  expect((await (await api.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  const saved: string[] = [];
  const created: string[] = [];
  try {
    for (const [i, name] of ["8104", "8105"].entries()) {
      const id = "export-room-" + name;
      const item = {
        id,
        name,
        roomManager: "示例",
        facility: "zhujiang",
        defaultSpecies: "mouse",
        defaultBillingItem: "mouse_standard",
      };
      await expect(await api.post("/api/rooms", { data: { item } })).toBeOK();
      created.push(id);
      const sheet = {
        month: "2026-11",
        roomId: id,
        roomName: name,
        pi: "示例组",
        owner: "示例人员",
        iacuc: "Z20268" + (10 + i),
        billingUnit: "cage_day",
        animalDetailEnabled: true,
        rows: [{ date: "2026-11-01", animalCount: 16, cageCount: 4 }],
      };
      const response = await api.post("/api/quantity-sheets", {
        multipart: { payload: JSON.stringify({ sheet }), file: quantityPaperPhoto("sample.png") },
      });
      await expect(response).toBeOK();
      saved.push((await response.json()).item.id);
    }
    await page.goto("/app");
    await openNavigationEntry(page, "饲养管理", "饲养运行数据");
    const region = page.getByRole("region", { name: "饲养运行数据工作区" });
    const open = region.getByRole("button", { name: "导出 Excel" });
    const dialog = page.getByRole("dialog", { name: "导出饲养运行数据" });
    const option = (text: string) =>
      page.locator(".ant-select-dropdown:visible .ant-select-item-option").getByText(text, { exact: true }).click();
    await open.click();
    await expect(dialog).toContainText("2026-11-30");
    await expect(dialog).toContainText("6、13、20、27、30 日");
    await dialog.getByText(/存档打印版/).click();
    await page.screenshot({ path: info.outputPath("room-export.png"), animations: "disabled" });
    const request = page.waitForRequest((r) => r.url().endsWith("/api/husbandry/export"));
    const zip = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "下载 ZIP" }).click();
    expect((await request).postDataJSON()).toMatchObject({
      layout: "roomMonthly",
      archive: true,
      period: "2026-11",
    });
    const bundle = await zip;
    await bundle.saveAs(info.outputPath(bundle.suggestedFilename()));
    expect(bundle.suggestedFilename()).toBe("饲养月报表-珠江新城（2026年11月） 2个饲养间.zip");
    await expect(dialog).toBeHidden();
    const update = page.waitForResponse((r) => r.url().endsWith("/api/husbandry/report"));
    await region.getByRole("combobox", { name: "饲养间", exact: true }).click();
    await option("8104");
    await page.keyboard.press("Escape");
    expect((await update).ok()).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await open.click();
    await expect(dialog).toContainText("珠江新城 · 8104");
    await expect
      .poll(() =>
        dialog.evaluate((element) => {
          for (let node: Element | null = element; node; node = node.parentElement) {
            if (getComputedStyle(node).opacity !== "1") return false;
          }
          return element.scrollWidth <= element.clientWidth;
        }),
      )
      .toBe(true);
    await page.screenshot({ path: info.outputPath("room-export-mobile.png"), animations: "disabled" });
    const excel = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "下载 Excel" }).click();
    const file = await excel;
    await file.saveAs(info.outputPath(file.suggestedFilename()));
    expect(file.suggestedFilename()).toBe("饲养月报表-珠江新城（2026年11月） 8104.xlsx");
    await expect(dialog).toBeHidden();
    await open.click();
    await dialog.getByText("负责人汇总", { exact: true }).click();
    const summary = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "下载 Excel" }).click();
    expect((await summary).suggestedFilename()).toBe("月度在养笼数_2026-11.xlsx");
  } finally {
    for (const id of saved) await api.delete("/api/quantity-sheets/" + id);
    for (const id of created) await api.delete("/api/rooms/" + id);
  }
});
