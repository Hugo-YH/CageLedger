import type { HusbandryReport } from "../../src/contracts/husbandry";
import {
  ensureTestInfrastructure,
  expect,
  openNavigationEntry,
  openQuantityEntry,
  selectQuantityPaperAttachment,
  test,
} from "./fixtures";

test("received purchase stays editable and month close, report and workbook agree", async ({ page }, testInfo) => {
  test.setTimeout(90000);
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
  await ensureTestInfrastructure(page);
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
    await expect(region.getByText(/逐月日均笼数/)).toBeVisible();
    const november = report.sections[0].rows.find((r) => r.facility === "all" && r.period === "2026-11");
    expect(november?.recordedDays).toBe(30);
    await expect(region.getByRole("meter", { name: "2026-11 月日均笼数" })).toHaveAttribute(
      "value",
      String(november?.recordedAvgCages),
    );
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
