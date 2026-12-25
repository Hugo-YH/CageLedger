import { randomUUID } from "node:crypto";
import { authenticateAuditAdmin, openAuditWorkspace } from "./auditSession";
import { expect, openNavigationEntry, openSettingsView, test } from "./fixtures";

test("Ant components follow system theme changes without navigation or reload", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await openSettingsView(page, "关于系统");
  const button = page.getByRole("button", { name: "刷新状态", exact: true });
  const lightColor = await button.evaluate((element) => getComputedStyle(element).color);
  const lightBackground = await button.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(button).not.toHaveCSS("color", lightColor);
  await expect(button).not.toHaveCSS("background-color", lightBackground);
  const themeScreenshot = testInfo.outputPath("system-theme-live-dark.png");
  await page.screenshot({ path: themeScreenshot, fullPage: true, animations: "disabled" });
  await testInfo.attach("system-theme-live-dark", {
    path: themeScreenshot,
    contentType: "image/png",
  });
  await page.getByRole("radiogroup", { name: "显示模式" }).getByText("浅色", { exact: true }).click();
  await expect(button).toHaveCSS("color", lightColor);
  await page.getByRole("radiogroup", { name: "显示模式" }).getByText("跟随系统", { exact: true }).click();
  await expect(button).not.toHaveCSS("color", lightColor);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(button).toHaveCSS("color", lightColor);
});

test("denied browser storage does not prevent login or workspace navigation", async ({ page }) => {
  await page.addInitScript(() => {
    for (const key of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, key, {
        configurable: true,
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        },
      });
    }
  });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await openNavigationEntry(page, "笼卡管理", "待接收批次");
  await expect(page.getByRole("region", { name: "待接收批次列表" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
});

// This list shares the managed database with ordering and toolbar tests.
// Avoid the mobile demo's unrelated billing sheets, index upload and pending batches.
const tableTest = test.extend({
  page: async ({ page }, run) => {
    const health = await page.request.get("/api/health");
    expect((await health.json()).database).toContain("cageledger-e2e-");
    await authenticateAuditAdmin(page, { realAnnouncements: true });
    const ids: string[] = [];
    try {
      for (let index = 0; index < 3; index++) {
        const id = `resize-${randomUUID()}`;
        const item = {
          id,
          batchNo: id,
          iacuc: "Z2026001",
          supplier: "列宽测试供应商",
          intakePurpose: "direct_sampling",
          pi: index === 0 ? "长名称演示课题组及联合研究中心项目负责人" : "演示课题组",
          owner: "演示人员",
          intakeDate: "2026-09-12",
          status: "pending_receipt",
          quantity: index + 1,
          species: "mouse",
          finalCardCount: 0,
        };
        await expect(await page.request.post("/api/intake-batches", { data: { item } })).toBeOK();
        ids.push(id);
      }
      await run(page);
    } finally {
      for (const id of ids) await expect(await page.request.delete(`/api/intake-batches/${id}`)).toBeOK();
    }
  },
});

tableTest(
  "business table resize persists without sorting requests and stays inside every viewport",
  async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAuditWorkspace(page, "intake-batches");
    const region = page.getByRole("region", { name: "待接收批次列表" });
    await expect(region).toBeVisible();
    const fixedHeaders = region.locator(".ant-table-thead th.ant-table-cell-fix-end");
    await expect(fixedHeaders).toHaveText(["状态", "操作"]);
    await expect(fixedHeaders.first()).toHaveCSS("position", "sticky");
    const actionsHeader = fixedHeaders.filter({ hasText: "操作" });
    await expect(actionsHeader).toHaveText("操作");
    await expect(actionsHeader).toHaveCSS("position", "sticky");
    const slider = region.getByRole("slider", { name: "调整选择列宽" });
    const actionSlider = region.getByRole("slider", { name: "调整操作列宽" });
    const initialWidth = Number(await slider.getAttribute("aria-valuenow"));
    const initialActionWidth = Number(await actionSlider.getAttribute("aria-valuenow"));
    const headerWidthsBeforeResize = await region
      .locator(".ant-table-thead > tr > th:not(.app-table-flex-spacer)")
      .evaluateAll((headers) => headers.map((header) => Math.round(header.getBoundingClientRect().width)));
    let requests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/intake-batches") requests += 1;
    });
    await slider.focus();
    await slider.press("ArrowRight");
    await slider.press("Enter");
    await expect(slider).toHaveAttribute("aria-valuenow", String(initialWidth + 16));
    const headerWidthsAfterResize = await region
      .locator(".ant-table-thead > tr > th:not(.app-table-flex-spacer)")
      .evaluateAll((headers) => headers.map((header) => Math.round(header.getBoundingClientRect().width)));
    expect(headerWidthsAfterResize.filter((_, index) => index !== 0)).toEqual(
      headerWidthsBeforeResize.filter((_, index) => index !== 0),
    );
    expect(headerWidthsAfterResize[0]).toBe(headerWidthsBeforeResize[0] + 16);
    await actionSlider.focus();
    // Widen first so the full 16px reduction stays above the declared 102px minimum.
    await actionSlider.press("ArrowRight");
    await actionSlider.press("ArrowRight");
    await expect(actionSlider).toHaveAttribute("aria-valuenow", String(initialActionWidth + 32));
    await actionSlider.press("ArrowLeft");
    await expect(actionSlider).toHaveAttribute("aria-valuenow", String(initialActionWidth + 16));
    const fixedActionGeometry = await actionsHeader.evaluate((element) => {
      const content = element.closest<HTMLElement>(".ant-table-content");
      const actions = Array.from(
        element.closest("table")?.querySelectorAll<HTMLElement>("tbody td.ant-table-cell-fix-end .table-actions") ?? [],
      );
      return {
        contentRight: Math.round(content?.getBoundingClientRect().right ?? 0),
        headerRight: Math.round(element.getBoundingClientRect().right),
        buttonsVisible:
          actions.length > 0 &&
          actions.every((action) => action.getBoundingClientRect().right <= element.getBoundingClientRect().right),
      };
    });
    expect(fixedActionGeometry.headerRight).toBe(fixedActionGeometry.contentRight);
    expect(fixedActionGeometry.buttonsVisible).toBe(true);
    expect(requests).toBe(0);
    // Navigating away immediately also verifies the pending preference is flushed on unmount.
    await page.getByRole("menuitem", { name: /总览/ }).click();
    await openNavigationEntry(page, "笼卡管理", "待接收批次");
    await expect(slider).toHaveAttribute("aria-valuenow", String(initialWidth + 16));
    await expect(actionSlider).toHaveAttribute("aria-valuenow", String(initialActionWidth + 16));
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1200, height: 900 },
      { width: 1180, height: 820 },
      { width: 992, height: 820 },
      { width: 768, height: 900 },
      { width: 760, height: 900 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(region).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
      if (viewport.width >= 768) {
        await expect(region.locator(".ant-table-content")).toHaveCSS("overflow-x", "auto");
        await expect(region.locator('[data-ui="mobile-record-list"]')).toHaveCount(0);
      } else {
        await expect(region.locator('[data-ui="mobile-record-list"] article').first()).toBeVisible();
        await expect(region.locator(".ant-table-content")).toHaveCount(0);
        expect(await region.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      if (viewport.width === 768) {
        const scrollOwners = await region.evaluate((element) => {
          const content = element.querySelector<HTMLElement>(".ant-table-content");
          return {
            contentCanScroll: Boolean(content && content.scrollWidth > content.clientWidth),
            regionCanScroll: element.scrollWidth > element.clientWidth,
          };
        });
        expect(scrollOwners).toEqual({ contentCanScroll: true, regionCanScroll: false });
      }
      const screenshot = testInfo.outputPath(`intake-table-${viewport.width}x${viewport.height}.png`);
      await page.screenshot({ path: screenshot, fullPage: true, animations: "disabled" });
      await testInfo.attach(`intake-table-${viewport.width}x${viewport.height}`, {
        path: screenshot,
        contentType: "image/png",
      });
    }
  },
);
