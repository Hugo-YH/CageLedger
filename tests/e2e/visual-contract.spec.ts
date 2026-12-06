import type { Page, TestInfo } from "@playwright/test";

import { expect, openQuantityEntry, openSettingsView, test } from "./fixtures";

test("remote workspace data uses the shared Ant skeleton while loading", async ({ page }) => {
  let releaseDashboardRequest: () => void = () => undefined;
  const dashboardRequest = new Promise<void>((resolve) => {
    releaseDashboardRequest = resolve;
  });
  await page.route("**/api/dashboard/overview**", async (route) => {
    await dashboardRequest;
    await route.continue();
  });

  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  const skeleton = page.locator("[data-ui='page-skeleton']");
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("aria-busy", "true");
  await expect(skeleton).toContainText("运营总览正在加载");

  releaseDashboardRequest();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
});

test("quantity workspace keeps its desktop and mobile layout contract", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await openQuantityEntry(page);

  const editor = page.locator(".quantity-entry-panel");
  const entryTable = page.locator(".quantity-entry-table");
  await expect(page.getByRole("heading", { name: "录入数量统计表", exact: true })).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(entryTable).toBeVisible();
  await expect(entryTable.locator("thead th")).toHaveCount(10);
  await expect(entryTable.locator(".ant-input").first()).toBeVisible();
  const animalDetails = page.getByRole("switch", { name: "动物数量", exact: true });
  await expect(animalDetails).toHaveAttribute("aria-checked", "false");
  await expect(entryTable.getByRole("combobox")).toHaveCount(0);
  await animalDetails.click();
  await expect(animalDetails).toHaveAttribute("aria-checked", "true");
  const addedCount = entryTable.getByRole("spinbutton", { name: "第 1 行增加", exact: true });
  const removedCount = entryTable.getByRole("spinbutton", { name: "第 1 行减少", exact: true });
  const addedType = entryTable.getByRole("combobox", { name: "第 1 行增加类型", exact: true });
  const removedType = entryTable.getByRole("combobox", { name: "第 1 行减少类型", exact: true });
  const visibleOptions = page.locator(".ant-select-dropdown:visible").getByRole("option");
  await expect(entryTable.getByRole("combobox")).toHaveCount(0);
  const fullAddedWidth = (await addedCount.boundingBox())!.width;
  const fullRemovedWidth = (await removedCount.boundingBox())!.width;
  await addedCount.fill("5");
  await expect(addedType).toBeVisible();
  await expect(removedType).toHaveCount(0);
  expect((await addedCount.boundingBox())!.width).toBeLessThan(fullAddedWidth);
  await addedType.click();
  await expect(visibleOptions).toHaveText(["购入", "转入", "分笼"]);
  const optionLabels = page.locator(".ant-select-dropdown:visible .ant-select-item-option-content");
  expect(
    await optionLabels.evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth)),
  ).toBe(true);
  await visibleOptions.getByText("转入", { exact: true }).click();
  await removedCount.fill("2");
  await expect(removedType).toBeVisible();
  expect((await removedCount.boundingBox())!.width).toBeLessThan(fullRemovedWidth);
  await removedType.click();
  await expect(visibleOptions).toHaveText(["取材", "死亡", "转出"]);
  await visibleOptions.getByText("转出", { exact: true }).click();
  const selectedTransfers = entryTable.locator(".quantity-type-select .ant-select-content-has-value");
  await expect(selectedTransfers).toHaveText(["转入", "转出"]);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await selectedTransfers.evaluateAll((labels) =>
        labels.every((label) => {
          const text = document.createRange();
          text.selectNodeContents(label.firstChild!);
          return text.getBoundingClientRect().width <= label.clientWidth;
        }),
      ),
      `转入、转出的选中值在 ${width}px 视口应完整显示`,
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await addedCount.fill("");
  await expect(addedType).toHaveCount(0);
  await expect(removedType).toBeVisible();
  expect((await addedCount.boundingBox())!.width).toBeCloseTo(fullAddedWidth, 0);
  await removedCount.fill("0");
  await expect(removedType).toHaveCount(0);
  expect((await removedCount.boundingBox())!.width).toBeCloseTo(fullRemovedWidth, 0);
  await expect(page.locator(".quantity-entry-wrap")).toHaveCSS("max-height", "none");

  await page.getByRole("textbox", { name: /月份/ }).click();
  const monthPanel = page.locator(".ant-picker-dropdown");
  const monthTable = monthPanel.locator(".ant-picker-content");
  await expect(monthPanel).toContainText("1月");
  await expect(monthPanel).toContainText("12月");
  await expect(monthTable).toHaveCSS("min-width", "0px");
  expect(
    await monthTable.evaluate((element) => element.scrollWidth <= element.clientWidth),
    "月份面板不应被业务表格样式撑宽或裁切",
  ).toBe(true);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /计费扩展选项/ }).click();
  const toggleLabels = page.locator(".quantity-animal-toggle-label");
  await expect(toggleLabels).toHaveCount(3);
  for (const label of await toggleLabels.all()) {
    await expect(label).toHaveCSS("font-size", "14px");
    await expect(label).toHaveCSS("line-height", "22px");
  }
  await attachViewport(page, testInfo, "quantity-1280");

  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(editor).toBeVisible();
  await expect(page.getByRole("button", { name: "保存统计表", exact: true })).toBeVisible();
  await attachViewport(page, testInfo, "quantity-1180");

  await page.setViewportSize({ width: 760, height: 900 });
  await expect(page.getByRole("button", { name: "保存统计表", exact: true })).toBeVisible();
  await expect(page.locator(".quantity-entry-wrap")).toHaveCSS("overflow-x", "auto");
  await attachViewport(page, testInfo, "quantity-760");

  const month = editor.locator('label[for="quantity-sheet-month"]');
  const registrar = editor.getByText("登记人员", { exact: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const monthBox = (await month.boundingBox())!;
    const registrarBox = (await registrar.boundingBox())!;
    if (width === 390) {
      expect(monthBox.y).toBeCloseTo(registrarBox.y, 0);
      expect(monthBox.x + monthBox.width).toBeLessThan(registrarBox.x);
    } else {
      expect(monthBox.y + monthBox.height).toBeLessThan(registrarBox.y);
    }
    await attachViewport(page, testInfo, `quantity-${width}`);
  }

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("button", { name: "保存统计表", exact: true })).toBeVisible();
  await attachViewport(page, testInfo, "quantity-landscape");
});

test("dashboard follows the system dark theme contract", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await attachViewport(page, testInfo, "dashboard-dark-1280");
});

test("primary actions and selected navigation use the official Ant Design blue", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page.locator("html")).toHaveCSS("--primary", "#1677ff");
  await expect(page.locator("html")).toHaveCSS("--button-primary", "#1677ff");
  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await expect(page.getByRole("main")).toContainText(/笼位管理|尚未创建饲养间/);
});

test("system status remains usable across supported viewports", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await openSettingsView(page, "关于系统");

  const download = page.getByRole("link", { name: "下载客户端证书", exact: true });
  const pulse = page.locator(".system-pulse-strip");
  for (const viewport of [
    { name: "1280", width: 1280, height: 900 },
    { name: "1180", width: 1180, height: 820 },
    { name: "760", width: 760, height: 900 },
    { name: "390", width: 390, height: 844 },
    { name: "landscape", width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(download).toBeVisible();
    await expect(pulse).toBeVisible();
    const containerWidth = await page
      .locator('[data-ui="system-status-page"]')
      .evaluate((element) => element.clientWidth);
    const columns = containerWidth < 320 ? 1 : containerWidth <= 720 ? 2 : containerWidth <= 1120 ? 3 : 6;
    await expect
      .poll(() => pulse.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length))
      .toBe(columns);
    expect(
      await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      })),
    ).toMatchObject({ clientWidth: viewport.width, scrollWidth: viewport.width });
    await attachViewport(page, testInfo, `system-status-${viewport.name}`);
  }
});

async function attachViewport(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
}
