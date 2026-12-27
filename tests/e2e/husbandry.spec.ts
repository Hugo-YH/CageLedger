import { writeFile } from "node:fs/promises";
import type { HusbandryReport } from "../../src/contracts/husbandry";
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
    await openNavigationEntry(page, "饲养费管理", "饲养运行报表");
    const region = page.getByRole("region", { name: "饲养运行报表工作区" });
    await expect(region.getByText("期末已确认只数", { exact: true }).first()).toBeVisible();
    await expect(region.getByText("登记日均笼数", { exact: true }).first()).toBeVisible();
    await expect(region.getByRole("columnheader", { name: /期末接收待核笔数/ }).first()).toBeVisible();
    await dismissNotice();
    const plots = region.locator(".husbandry-plots");
    await expect(plots.locator("canvas")).toHaveCount(2);
    const samples = [];
    const service = region.locator(".husbandry-pair").first();
    await expect(service.getByText("记录完整性")).toBeVisible();
    await expect(service.getByText("期间服务量")).toBeVisible();
    for (const [width, height] of [
      [1366, 900],
      [1180, 850],
      [760, 970],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect
        .poll(() => plots.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length))
        .toBe(width >= 1180 ? 2 : 1);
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
        .locator(".husbandry-metrics, .husbandry-plots, .husbandry-pair, .husbandry-ranked")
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
      samples.push({ width, height, layout });
      await page.screenshot({ path: testInfo.outputPath("husbandry-overview-" + width + ".png") });
      if (width === 1366 || width === 390) {
        await service.screenshot({ path: testInfo.outputPath("husbandry-service-" + width + ".png") });
        await region
          .locator(".husbandry-pair")
          .last()
          .screenshot({ path: testInfo.outputPath("husbandry-flow-" + width + ".png") });
        await region.getByRole("button", { name: "导出 Excel" }).scrollIntoViewIfNeeded();
      }
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    await writeFile(testInfo.outputPath("husbandry-layout.json"), JSON.stringify(samples, null, 2));
    await plots.getByText("只数", { exact: true }).click();
    await expect(plots.getByText("登记只数（只）")).toBeVisible();
    await plots.getByRole("button", { name: "每日明细" }).click();
    await expect(page.getByRole("dialog").getByRole("columnheader", { name: /登记只数/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await plots.getByText("笼数", { exact: true }).click();
    await plots.getByText("周五与月末", { exact: true }).click();
    await plots.getByRole("button", { name: "取数日明细" }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByText("11-06 周五")).toBeVisible();
    await expect(drawer.getByText("11-30 月末")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await plots.getByText("每日", { exact: true }).click();
    await plots.getByText("动物种类", { exact: true }).click();
    await plots.getByRole("button", { name: "全部种类" }).click();
    await expect(drawer).toContainText("小鼠");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await region.getByRole("button", { name: "折算前后对照" }).click();
    await expect(drawer).toContainText("四舍五入取整");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await service.getByText("只日", { exact: true }).click();
    await service.getByText("课题组", { exact: true }).click();
    await expect(service.getByText("已知只日 / 占比")).toBeVisible();
    await region.getByRole("button", { name: "到货明细", exact: true }).click();
    await expect(region.getByRole("row").filter({ hasText: id }).first()).toContainText("2026-11-04");
    await region.getByRole("tab", { name: "伦理项目明细" }).click();
    await expect(region.getByRole("row").filter({ hasText: iacuc }).first()).toContainText("已确认");
    const downloadButton = region.getByRole("button", { name: "导出 Excel" });
    await expect(downloadButton).toBeInViewport();
    await dismissNotice();
    await page.screenshot({ path: testInfo.outputPath("husbandry-projects.png") });
    const downloaded = page.waitForEvent("download");
    await region.getByRole("button", { name: "导出 Excel" }).click();
    expect((await downloaded).suggestedFilename()).toContain("2026-11.xlsx");
    const annual = page.waitForResponse(
      (r) => r.url().endsWith("/api/husbandry/report") && r.request().postDataJSON()?.period === "2026",
    );
    await region.getByText("年报", { exact: true }).click();
    const report: HusbandryReport = await (await annual).json();
    await region.getByRole("tab", { name: "设施运行总览" }).click();
    await expect(plots.getByText(/逐月日均笼数/)).toBeVisible();
    const november = report.sections[0].rows.find((r) => r.facility === "all" && r.period === "2026-11");
    expect(november?.recordedDays).toBe(30);
    const hasClosingCages = report.charts.rooms.some((room) => room.cages != null);
    await expect(plots.locator("canvas")).toHaveCount(hasClosingCages ? 2 : 1);
    if (!hasClosingCages) await expect(plots.getByText("所选范围没有可展示的笼数")).toBeVisible();
    await plots.getByRole("button", { name: "逐月明细" }).click();
    await expect(drawer.getByRole("row").filter({ hasText: "11月" })).toContainText(String(november?.recordedAvgCages));
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await plots.getByText("月末", { exact: true }).click();
    await expect(plots.getByText("月末笼数（笼）")).toBeVisible();
    await region.getByRole("tab", { name: "每日饲养统计" }).click();
    await expect(region.getByRole("columnheader", { name: /日期类型/ }).first()).toBeVisible();
    await dismissNotice();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(region.getByText("详情", { exact: true }).first()).toBeVisible();
    await downloadButton.scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(downloadButton).toBeInViewport();
    await expect(region.getByText("单日最高笼数", { exact: true })).toBeInViewport();

    await page.screenshot({ path: testInfo.outputPath("husbandry-mobile.png") });
  } finally {
    if (sheetId) await page.request.delete("/api/quantity-sheets/" + sheetId);
    await page.request.delete("/api/intake-batches/" + id);
  }
});

test("facility load, a partial delivery and room drill-down follow the same scope", async ({ page }, info) => {
  test.setTimeout(125000);
  const api = page.request;
  await page.clock.setFixedTime(new Date(2026, 9, 30, 11));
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
        const size = island ? 1 : 4;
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
    const report: HusbandryReport = await (await reportRequest).json();
    const total = report.sections[0].rows.find((row) => row.period === "2026-10" && row.facility === "all");
    expect(total).toMatchObject({
      delivered: 37,
      deliveryCount: 1,
      openDeliveries: 1,
      receiptCount: 0,
      roomCount: 5,
      recordedMaxCages: 124,
    });
    await expect(region.getByText(/与上月相比/)).toBeVisible();
    await expect(download).toBeEnabled();
    await expect(region.locator(".husbandry-plots canvas")).toHaveCount(2);
    const peak = region.getByRole("button", { name: "高峰日房间构成" });
    await peak.focus();
    await expect(peak).toBeFocused();
    await page.screenshot({ path: info.outputPath("report-overview.png") });
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "高峰日房间构成" });
    await expect(drawer).toContainText("124 笼");
    const peakRoom = drawer.getByRole("row").filter({ hasText: "8014" });
    await expect(peakRoom).toContainText("41");
    await expect(peakRoom).toBeInViewport({ ratio: 0.99 });
    await expect(peakRoom.getByRole("cell").last()).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: info.outputPath("report-peak.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    const services = region.locator(".husbandry-pair").first();
    await region.getByRole("combobox", { name: "报表字段组" }).click();
    await page.getByText("数据质量", { exact: true }).last().click();
    await expect(region.getByRole("columnheader", { name: /只数完整天数/ }).first()).toBeVisible();
    await services.screenshot({ path: info.outputPath("report-rooms.png") });
    await services.getByText("课题组", { exact: true }).click();
    await services.getByText("只日", { exact: true }).click();
    await expect(services.getByText(rooms[3].pi)).toBeVisible();
    await services.screenshot({ path: info.outputPath("report-groups.png") });
    await region
      .locator(".husbandry-pair")
      .last()
      .screenshot({ path: info.outputPath("report-deliveries.png") });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => services.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await services.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await expect(services.getByText("期间服务量")).toBeInViewport();
    await page.screenshot({ path: info.outputPath("report-groups-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 970 });
    await download.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("report-dark.png") });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await services.getByRole("button", { name: "查看" + pi + "的伦理项目" }).click();
    await expect(region.getByRole("tab", { name: "伦理项目明细", selected: true })).toBeVisible();
    await expect(region.getByRole("row").filter({ hasText: ref }).first()).toBeVisible();
    await expect(region.getByRole("row").filter({ hasText: rooms[1].iacuc })).toHaveCount(0);
    await region.getByRole("tab", { name: "到货登记明细" }).click();
    const entry = region.getByRole("row").filter({ hasText: tag }).first();
    await expect(entry).toContainText("37");
    await expect(entry).toContainText("尚未收齐");
    await region.getByRole("button", { name: "重置筛选" }).click();
    await region.getByRole("tab", { name: "设施运行总览" }).click();
    await region.getByText("年报", { exact: true }).click();
    await region.getByRole("button", { name: "逐月明细" }).click();
    await page.getByRole("button", { name: "查看10月月报" }).click();
    await expect(region.getByText(/2026-10 月报/)).toBeVisible();
    await peak.click();
    await drawer.getByRole("button", { name: "8014" }).click();
    await expect(region.getByRole("row").filter({ hasText: ref }).first()).toBeVisible();
    await expect(region.getByRole("row").filter({ hasText: rooms[2].iacuc })).toHaveCount(0);
    await region.getByRole("tab", { name: "设施运行总览" }).click();
    await region.getByRole("combobox", { name: "设施", exact: true }).click();
    await page.getByText("生物岛", { exact: true }).last().click();
    await expect(region.getByText(/生物岛 · 2026-10 月报/)).toBeVisible();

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
