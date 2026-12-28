import { writeFile } from "node:fs/promises";
import type { MonthlyCages } from "../../src/contracts/husbandry";
import {
  expect,
  openNavigationEntry,
  openQuantityEntry,
  selectQuantityPaperAttachment,
  quantityPaperPhoto,
  seedTestInfrastructure,
  test,
} from "./fixtures";

test("received purchase stays editable and month close, report and workbook agree", async ({ page }, testInfo) => {
  test.setTimeout(150000);
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  const dismissNotice = async () => {
    const close = page.locator(".ant-notification-notice-close").first();
    if (await close.isVisible()) await close.click();
  };
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  expect((await (await page.request.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  await seedTestInfrastructure(page.request);
  const id = "husbandry-e2e-" + Date.now();
  const iacuc = "Z2026856";
  const intakeDate = "2026-11-04";
  let sheetId = "";
  try {
    await expect(
      await page.request.post("/api/intake-batches", {
        data: {
          item: {
            id,
            batchNo: id,
            status: "pending_print",
            roomName: "8014",
            iacuc,
            supplier: "验收供应商",
            pi: "运行报表验收",
            owner: "验收实验员",
            receiverName: "系统管理员",
            species: "mouse",
            quantity: 30,
            finalCardCount: 1,
            intakeDate,
            endDate: "2026-11-30",
            cards: [],
          },
        },
      }),
    ).toBeOK();
    await expect(await page.request.post("/api/intake-batches/mark-printed", { data: { ids: [id] } })).toBeOK();
    await expect(
      await page.request.post("/api/intake-batches/confirm-receipt", {
        data: { ids: [id], actualReceiptDates: { [id]: intakeDate } },
      }),
    ).toBeOK();
    await page.goto("/app");
    await openQuantityEntry(page);
    await page.getByRole("combobox", { name: "房间号", exact: true }).click();
    await page.locator(".ant-select-dropdown").getByText("8014", { exact: true }).click();
    await expect(page.getByRole("switch", { name: "动物数量", exact: true })).toBeChecked();
    await page.getByLabel("第 1 行结余总数", { exact: true }).fill("0");
    await page.getByLabel("第 1 行结余笼数", { exact: true }).fill("3");
    await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill(iacuc);
    await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("运行报表验收");
    const purchase = page.getByLabel("第 2 行增加", { exact: true });
    await expect(purchase).toHaveValue("30");
    await expect(page.getByLabel("第 2 行日期", { exact: true })).toHaveValue("2026-11-09");
    await purchase.fill("28");
    await selectQuantityPaperAttachment(page);
    await page.getByRole("button", { name: "保存统计表", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "确认保存数量统计表" });
    await expect(confirm).toContainText("结余 28 只");
    await expect(confirm).toContainText("预约 30 只");
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/api/quantity-sheets") && r.request().method() === "POST",
    );
    await confirm.getByRole("button", { name: "确认保存", exact: true }).click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBeTruthy();
    const item = (await response.json()).item;
    sheetId = item.id;
    expect(item.husbandry.status).toBe("confirmed");
    expect(item.rows[1].addedCount).toBe(28);
    await expect(confirm).toBeHidden();
    await dismissNotice();
    await page.clock.setFixedTime(new Date(2026, 11, 10, 12));
    const pending = page.waitForResponse((r) => r.url().endsWith("/api/husbandry/report"));
    await openNavigationEntry(page, "饲养费管理", "饲养运行报表");
    const region = page.getByRole("region", { name: "饲养运行报表工作区" });
    const result: MonthlyCages = await (await pending).json();
    expect(result.period).toBe("2026-11");
    const row = result.principals.find((p) => p.pi === "运行报表验收");
    expect(row).toMatchObject({ average: 3, closing: 3, cageDays: 90, days: Array(30).fill(3) });
    await expect(region.getByRole("row").filter({ hasText: "运行报表验收" })).toContainText("3");
    await expect(region.locator("canvas")).toHaveCount(1);
    const downloaded = page.waitForEvent("download");
    await region.getByRole("button", { name: "导出 Excel" }).click();
    expect((await downloaded).suggestedFilename()).toContain("2026-11.xlsx");
    await dismissNotice();
    const month = region.getByLabel("报表月份", { exact: true });
    await month.fill("2024-01");
    await month.press("Enter");
    await expect(region.getByText("2024-01 所选范围没有已保存的数量统计表")).toBeVisible();
    await expect(region.getByRole("button", { name: "导出 Excel" })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath("husbandry-empty.png") });
  } finally {
    if (sheetId) await page.request.delete("/api/quantity-sheets/" + sheetId);
    await page.request.delete("/api/intake-batches/" + id);
  }
});

test("monthly cage trends and PI shares follow the selected rooms regardless of partial deliveries", async ({
  page,
}, info) => {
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
        const opening = room.base - (prior ? 3 : 0);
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
        const response = await api.post("/api/quantity-sheets", {
          multipart: { payload: JSON.stringify({ sheet }), file: quantityPaperPhoto("sample.png") },
        });
        expect(response.ok(), await response.text()).toBeTruthy();
        saved.push((await response.json()).item.id);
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
    const url = "/api/intake-batches";
    const item = {
      id: tag,
      batchNo: tag,
      quantity: 100,
      finalCardCount: 20,
      suggestedAnimalsPerCage: 5,
      suggestedCardCount: 20,
      intakeDate: "2026-10-04",
      species: "mouse",
      roomName: "8014",
      supplier: "合成示例",
      pi,
      iacuc: ref,
      owner: "示例实验员",
      status: "pending_print",
      cards: [],
    };
    await expect(await api.post(url, { data: { item } })).toBeOK();
    await expect(await api.post(url + "/mark-printed", { data: { ids: [tag] } })).toBeOK();
    const version = (await (await api.get(url + "/" + tag)).json()).item.updatedAt;
    await expect(
      await api.post(url + "/confirm-receipt", {
        data: {
          ids: [tag],
          actualReceiptDates: { [tag]: item.intakeDate },
          expectedVersions: { [tag]: version },
          arrivals: { [tag]: { actualQuantity: 37 } },
        },
      }),
    ).toBeOK();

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
    expect(report).toMatchObject({ period: "2026-10", sheetCount: 5, closing: 104, cageDays: 3514, recordedDays: 31 });
    expect(report.days[0]).toBe(99);
    expect(report.principals[0]).toMatchObject({ pi, average: 39, closing: 37, cageDays: 1209, share: 1209 / 3514 });
    await expect(download).toBeEnabled();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113.35", "104"]);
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
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await primary.click();
        await expect(region.getByRole("region", { name: pi + "的每日在养趋势" })).toBeInViewport();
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
    await expect(firstRow).toContainText("34.4%");
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.screenshot({ path: info.outputPath("husbandry-principal.png") });
    await region.getByRole("button", { name: "返回总趋势" }).click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113.35", "104"]);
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
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["113.35", "104"]);
    await choose("设施", "生物岛");
    const month = region.getByLabel("报表月份", { exact: true });
    await month.fill("2026-09");
    await month.press("Enter");
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["87", "84"]);
    const search = region.getByLabel("搜索项目负责人", { exact: true });
    await search.fill("检索示例5");
    const cleared = region.getByRole("row").filter({ hasText: "检索示例5" });
    await expect(cleared.getByRole("cell")).toHaveText(["检索示例5", "0.5", "0", "0.6%"]);
    await expect(primary).toHaveCount(0);
    await cleared.getByRole("button").click();
    await expect(region.locator(".husbandry-metrics strong")).toHaveText(["0.5", "0"]);
    await expect(region.getByRole("region", { name: "检索示例5的每日在养趋势" })).toContainText("16日 0 笼");
    await search.fill("");
    await expect(primary).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await search.fill("检索示例2");
    await expect(region.getByRole("row").filter({ hasText: "检索示例2" })).toContainText("0.6%");
    await expect(primary).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("husbandry-search-mobile.png") });
    // A partial delivery owns issued cards. Only the isolated database is disposable.
    const deletion = await api.delete(url + "/" + tag);
    expect(deletion.ok()).toBe(false);
    expect((await deletion.json()).error).toContain("分次接收批次已关联历史笼卡");
    expect((await (await api.get(url + "/" + tag)).json()).item.receivedQuantity).toBe(37);
  } finally {
    for (const id of saved.reverse()) await api.delete("/api/quantity-sheets/" + id);
    for (const id of added) await api.delete("/api/rooms/" + id);
  }
});
