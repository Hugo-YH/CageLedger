import type { Page } from "@playwright/test";
import {
  seedTestInfrastructure,
  expect,
  openQuantityEntry,
  openSavedQuantitySheets,
  quantityPaperPhoto,
  test,
} from "./fixtures";

async function confirmQuantitySave(page: Page, id?: string) {
  const route = id ? "/api/quantity-sheets/" + id : "/api/quantity-sheets";
  const dialog = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith(route) && response.request().method() === (id ? "PUT" : "POST"),
    ),
    dialog.getByRole("button", { name: "确认保存", exact: true }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(id ? 200 : 201);
  await expect(dialog).toHaveCount(0);
  return (await saved.json()).item;
}

test("手机数量表验证、轮转、合并照片、筛选与编辑保留原附件", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const code = "Z2026198";
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedTestInfrastructure(page.request);
  await page.goto("/app");
  await openQuantityEntry(page);
  const save = page.getByRole("button", { name: "保存统计表", exact: true });
  const room = page.getByRole("button", { name: "房间号", exact: true });
  const cages = page.getByLabel("第 1 行结余笼数", { exact: true });
  await save.click();
  await expect(room).toBeFocused();
  await room.click();
  await page.getByRole("dialog", { name: "房间号", exact: true }).getByText("确定", { exact: true }).click();
  await expect(room).not.toHaveText("请选择房间号");
  await save.click();
  await expect(page.getByLabel("IACUC 编号", { exact: true })).toBeFocused();
  await page.getByLabel("IACUC 编号", { exact: true }).fill(code);
  await page.getByLabel("项目负责人", { exact: true }).fill("移动数量验证");
  await page.screenshot({ path: testInfo.outputPath("quantity-fields-390.png") });
  await cages.fill("6");
  await cages.press("Tab");
  await expect(page.getByRole("button", { name: "第 2 行日期", exact: true })).toBeFocused();
  // Neither edge of the tablet breakpoint may drop the draft held by the row.
  await page.setViewportSize({ width: 768, height: 430 });
  await expect(page.getByRole("combobox", { name: "房间号", exact: true })).toBeVisible();
  await expect(cages).toHaveValue("6");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(room).toBeVisible();
  await expect(cages).toHaveValue("6");
  await save.click();
  const confirmation = page.getByRole("dialog", { name: "确认保存数量统计表" });
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
  const attachment = page.getByRole("group", { name: "纸质数量统计表（选填）" });
  await attachment
    .locator('input[type="file"]')
    .setInputFiles([quantityPaperPhoto("首页.png"), quantityPaperPhoto("续页.png")]);
  await expect(page.getByRole("list", { name: "待保存的纸质附件" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "预览 首页.png" }).click();
  await expect(page.getByRole("dialog", { name: "纸质附件预览", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭预览" }).click();
  await page.screenshot({ path: testInfo.outputPath("quantity-paper-375.png") });
  await save.click();
  const item = await confirmQuantitySave(page);
  expect(item.paperAttachment.sheetId).toBe(item.id);
  expect(item.rows[0].cageCount).toBe(6);
  try {
    const original = await page.request.get("/api/quantity-sheets/" + item.id + "/paper-attachment");
    expect(original.status()).toBe(200);
    await openSavedQuantitySheets(page);
    await page.getByRole("button", { name: "筛选IACUC", exact: true }).click();
    const filter = page.getByRole("dialog").filter({ hasText: code });
    await filter.getByText(code, { exact: true }).click();
    await filter.getByRole("button", { name: /^应用/ }).click();
    const article = page.getByRole("article").filter({ hasText: code });
    await expect(article).toHaveCount(1);
    await article.getByRole("button", { name: "编辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑数量统计表", exact: true });
    await expect(editor.getByText(item.paperAttachment.fileName)).toBeVisible();
    await page.setViewportSize({ width: 320, height: 740 });
    await editor.getByLabel("第 1 行结余笼数", { exact: true }).fill("7");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const saveEdits = editor.getByRole("button", { name: "保存统计表", exact: true });
    await expect(saveEdits).toBeInViewport();
    await editor.getByRole("button", { name: "关闭", exact: true }).click();
    const keepEditing = page.getByRole("button", { name: "继续编辑", exact: true });
    await expect(keepEditing).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("quantity-discard-guard-320.png"), animations: "disabled" });
    await keepEditing.click();
    await expect(keepEditing).toBeHidden();
    await expect(page.locator(".cl-mobile-confirm:visible")).toHaveCount(0);
    await expect(editor.getByLabel("第 1 行结余笼数", { exact: true })).toHaveValue("7");
    await page.screenshot({ path: testInfo.outputPath("quantity-edit-320.png") });
    await saveEdits.click();
    await confirmQuantitySave(page, item.id);
    await expect(editor).toHaveCount(0);
    const detail = await page.request.get("/api/quantity-sheets/" + item.id);
    expect((await detail.json()).item.rows[0].cageCount).toBe(7);
    const retained = await page.request.get("/api/quantity-sheets/" + item.id + "/paper-attachment");
    expect(await retained.body()).toEqual(await original.body());
  } finally {
    await page.request.delete("/api/quantity-sheets/" + item.id);
  }
});
