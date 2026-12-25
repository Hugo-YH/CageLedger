import { compatibilityCase } from "./compatibilityCases";
import type { Page } from "@playwright/test";
import { openAuthenticatedAuditPage } from "./auditSession";
import { expect, test } from "./fixtures";

async function selectAcrossPages(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const sources = Array.from({ length: 31 }, (_, index) => ({
    id: `toolbar-source-${index + 1}`,
    batchNo: `工具栏来源-${index + 1}`,
    intakeDate: "2026-09-09",
    supplier: "检疫选择测试供应商",
    strainStandard: "C57BL/6J",
    species: "mouse",
    quantity: 5,
    pi: "选择范围测试课题组",
    quarantineStatus: "待检疫",
  }));
  await page.route("**/api/quarantine/sources?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    expect(limit).toBe(20);
    return route.fulfill({
      json: {
        items: sources.slice(offset, offset + limit),
        page: { total: sources.length, offset, limit, hasMore: offset + limit < sources.length },
      },
    });
  });
  const [firstPage] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/quarantine/sources"),
    openAuthenticatedAuditPage(page, { initialView: "quarantine-batches" }),
  ]);
  expect(firstPage.ok()).toBe(true);
  const toolbar = page.getByRole("group", { name: "待检疫列表操作", exact: true });
  const filters = page.getByRole("group", { name: "待检疫列表操作筛选", exact: true });
  const rows = page.getByRole("region", { name: "待检疫动物列表" }).locator("tbody tr[data-row-key]");
  await expect(rows).toHaveCount(20);
  await expect(toolbar).toHaveCount(1);
  await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  await expect(toolbar).toHaveCSS("position", "relative");
  const firstSource = page.getByRole("checkbox", { name: "选择工具栏来源-1", exact: true });
  await firstSource.check();
  await expect(toolbar).toContainText("已选 1 项");
  await page.locator(".ant-pagination-item-2").click();
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toContainText("工具栏来源-21");
  await page.getByRole("checkbox", { name: "选择工具栏来源-31", exact: true }).check();
  await expect(toolbar).toContainText("已选 2 项");
  await expect(toolbar.locator(".ant-btn-primary")).toHaveCount(1);
  await expect(toolbar.getByRole("button", { name: "用所选动物新建检疫批次（2）" })).toBeEnabled();
  return { toolbar, filters, firstSource };
}

test(
  "selected quarantine toolbar stays visible without overflow across viewports",
  compatibilityCase("quarantine-toolbar-layout"),
  async ({ page }, testInfo) => {
    const { toolbar, filters } = await selectAcrossPages(page);
    for (const [width, height] of [
      [1440, 900],
      [1180, 900],
      [844, 390],
      [760, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(toolbar).toContainText("已选 2 项");
      await expect(toolbar).toHaveCSS("position", height <= 500 ? "relative" : "sticky");
      await expect(filters).toHaveCSS("position", "static");
      const metrics = await toolbar.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          display: style.display,
          columns: style.gridTemplateColumns,
          gap: style.gap,
          minWidth: style.minWidth,
          overflow: style.overflow,
          position: style.position,
          zIndex: style.zIndex,
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
          toolbarOverflow: element.scrollWidth > element.clientWidth,
        };
      });
      expect(metrics.pageOverflow).toBe(false);
      expect(metrics.toolbarOverflow).toBe(false);
      await testInfo.attach(`selected-toolbar-${width}-computed-style`, {
        body: JSON.stringify(metrics),
        contentType: "application/json",
      });
      await page.screenshot({ path: testInfo.outputPath(`selected-toolbar-${width}.png`) });
    }
  },
);

test(
  "quarantine selection survives pagination and clears when date or status scope changes",
  compatibilityCase("quarantine-selection"),
  async ({ page }) => {
    const { toolbar, firstSource } = await selectAcrossPages(page);
    await page.setViewportSize({ width: 760, height: 900 });

    await expect(toolbar.getByRole("button", { name: "新建空白检疫批次", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "本页操作", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "新建空白检疫批次", exact: true })).toBeEnabled();
    await page.getByRole("menuitem", { name: "清空选择", exact: true }).click();
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    const row = page.getByRole("article").filter({ hasText: "工具栏来源-31" });
    await expect(row).toHaveCount(1);
    const selection = page.getByRole("checkbox", { name: "选择工具栏来源-31" });
    await expect(selection).not.toBeChecked();
    await row.locator("label").filter({ has: selection }).click();
    await expect(selection).toBeChecked();
    await expect(toolbar).toContainText("已选 1 项");
    const poolHelp = page.getByRole("button", { name: "待检疫动物说明", exact: true });
    await expect(poolHelp).toHaveCSS("height", "44px");
    await expect(poolHelp).toHaveCSS("width", "44px");
    await poolHelp.click();
    await expect(page.locator(".ant-popover").filter({ visible: true })).toBeInViewport();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);

    await page.setViewportSize({ width: 1440, height: 900 });
    for (const name of ["检疫池接收起始日期", "检疫池接收结束日期"]) {
      await page.getByRole("textbox", { name, exact: true }).fill("2026-09-09");
      await page.getByRole("textbox", { name, exact: true }).press("Enter");
      await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
      await expect(page.getByText("范围已变化，已清空选择", { exact: true }).last()).toBeVisible();
      await expect(toolbar).toHaveCSS("position", "relative");
      await firstSource.check();
      await expect(toolbar).toContainText("已选 1 项");
    }
    await page.getByRole("combobox", { name: "检疫池范围", exact: true }).click();
    await page
      .locator(".ant-select-dropdown")
      .filter({ visible: true })
      .getByText("全部已接收动物", { exact: true })
      .click();
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await expect(toolbar.getByRole("button", { name: "清空选择", exact: true })).toHaveCount(0);
  },
);
