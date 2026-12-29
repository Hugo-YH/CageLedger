import type { MonthlyCages } from "../../src/contracts/husbandry";
import {
  expect,
  openNavigationEntry,
  openQuantityEntry,
  selectQuantityPaperAttachment,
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
    // An extra delivery for the same room and PI must not change the saved cage balances.
    const api = page.request;
    const tag = id + "-partial";
    const url = "/api/intake-batches";
    const partial = {
      id: tag,
      batchNo: tag,
      quantity: 100,
      finalCardCount: 20,
      suggestedAnimalsPerCage: 5,
      suggestedCardCount: 20,
      intakeDate,
      species: "mouse",
      roomName: "8014",
      supplier: "合成示例",
      pi: "运行报表验收",
      iacuc,
      owner: "示例实验员",
      status: "pending_print",
      cards: [],
    };
    await expect(await api.post(url, { data: { item: partial } })).toBeOK();
    await expect(await api.post(url + "/mark-printed", { data: { ids: [tag] } })).toBeOK();
    const version = (await (await api.get(url + "/" + tag)).json()).item.updatedAt;
    await expect(
      await api.post(url + "/confirm-receipt", {
        data: {
          ids: [tag],
          actualReceiptDates: { [tag]: partial.intakeDate },
          expectedVersions: { [tag]: version },
          arrivals: { [tag]: { actualQuantity: 37 } },
        },
      }),
    ).toBeOK();

    await page.clock.setFixedTime(new Date(2026, 11, 10, 12));
    const pending = page.waitForResponse((r) => r.url().endsWith("/api/husbandry/report"));
    await openNavigationEntry(page, "饲养管理", "饲养运行数据");
    const region = page.getByRole("region", { name: "饲养运行数据工作区" });
    const result: MonthlyCages = await (await pending).json();
    expect(result.period).toBe("2026-11");
    const row = result.principals.find((p) => p.pi === "运行报表验收");
    expect(row).toMatchObject({ average: 3, closing: 3, cageDays: 90, days: Array(30).fill(3) });
    await expect(region.getByRole("row").filter({ hasText: "运行报表验收" })).toContainText("3");
    await expect(region.locator("canvas")).toHaveCount(1);
    await region.getByRole("button", { name: "导出 Excel" }).click();
    const dialog = page.getByRole("dialog", { name: "导出饲养运行数据" });
    await dialog.getByText("负责人汇总", { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: "负责人汇总" })).toBeChecked();
    const downloaded = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "下载 Excel" }).click();
    const workbook = await downloaded;
    expect(workbook.suggestedFilename()).toBe("月度在养笼数_2026-11.xlsx");
    await workbook.saveAs(testInfo.outputPath(workbook.suggestedFilename()));
    await expect(dialog).toBeHidden();
    await dismissNotice();
    const month = region.getByLabel("报表月份", { exact: true });
    await month.fill("2024-01");
    await month.press("Enter");
    await expect(region.getByText("2024-01 所选范围没有已保存的数量统计表")).toBeVisible();
    await expect(region.getByRole("button", { name: "导出 Excel" })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath("husbandry-empty.png") });
    // A partial delivery owns issued cards. Only the isolated database is disposable.
    const deletion = await api.delete(url + "/" + tag);
    expect(deletion.ok()).toBe(false);
    expect((await deletion.json()).error).toContain("分次接收批次已关联历史笼卡");
    expect((await (await api.get(url + "/" + tag)).json()).item.receivedQuantity).toBe(37);
  } finally {
    if (sheetId) await page.request.delete("/api/quantity-sheets/" + sheetId);
    await page.request.delete("/api/intake-batches/" + id);
  }
});
