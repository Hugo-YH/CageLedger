import { compatibilityCase } from "./compatibilityCases";
import { authenticateAuditAdmin, openAuditWorkspace } from "./auditSession";
import type { Locator, Page, Request } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { expect, openNavigationEntry, openWorkflowCenter, seedTestInfrastructure, test } from "./fixtures";

const months = ["2026-10", "2026-09", "2025-10"];
const timestamps = ["2026-10-27T17:00:00.000Z", "2026-10-28T01:00:00.000Z"];
test.use({ timezoneId: "Asia/Shanghai" });

async function prepareDateFilters(page: Page) {
  await authenticateAuditAdmin(page, { realAnnouncements: true });
  await seedTestInfrastructure(page.request);
}

function columnFilters(request: Request) {
  return JSON.parse(new URL(request.url()).searchParams.get("columnFilters") || "{}") as Record<string, string[]>;
}

async function openTree(page: Page, label: string, mobile = false) {
  await page.getByRole("button", { name: `筛选${label}`, exact: true }).click();
  const panel = mobile
    ? page.getByRole("dialog", { name: `筛选${label}`, exact: true })
    : page.getByRole("group", { name: `筛选${label}选项`, exact: true });
  const treeName = label === "日期" ? "日期筛选" : `${label}日期筛选`;
  await expect(panel.getByRole("tree", { name: treeName, exact: true })).toBeVisible();
  return panel;
}

async function expandYear(panel: Locator, year = "2026年") {
  const treeitem = panel.getByRole("treeitem", { name: new RegExp(`^${year}`) });
  if ((await treeitem.getAttribute("aria-expanded")) !== "true") await treeitem.locator(".ant-tree-switcher").click();
  await expect(treeitem).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".ant-tree-treenode-motion")).toHaveCount(0);
}

async function finishFilter(panel: Locator) {
  const done = panel.getByRole("button", { name: "完成", exact: true });
  await expect(done).toBeInViewport({ ratio: 1 });
  await expect(done).toBeEnabled();
  await done.click();
  await expect(panel).toBeHidden();
}

async function installDateOptionMocks(page: Page) {
  await page.route("**/api/filter-options?*", async (route) => {
    const column = new URL(route.request().url()).searchParams.get("column");
    await route.fulfill({
      json: {
        items: (column === "updatedAt" || column === "createdAt" ? timestamps : months).map((value) => ({
          value,
          label: value,
          count: 1,
        })),
      },
    });
  });
  await page.route("**/api/settlement-candidates/filter-options?*", (route) =>
    route.fulfill({ json: { items: months.map((value) => ({ value, label: value, count: 1 })) } }),
  );
  await page.route("**/api/technical-services/**/filter-options?*", (route) =>
    route.fulfill({ json: { items: months.map((value) => ({ value, label: value, count: 1 })) } }),
  );
  await page.route("**/api/feedback/filter-options?*", (route) =>
    route.fulfill({ json: { items: timestamps.map((value) => ({ value, label: value, count: 1 })) } }),
  );
}

test(
  "intake date tree submits exact selected days and keeps pending dates distinct",
  compatibilityCase("intake-date-tree"),
  async ({ page }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepareDateFilters(page);
    const stamp = Date.now();
    const ids = [`date-tree-${stamp}-a`, `date-tree-${stamp}-b`, `date-tree-${stamp}-c`, `date-tree-${stamp}-pending`];
    const dates = ["2026-10-28", "2026-10-29", "2025-10-28", ""];
    try {
      for (const [index, id] of ids.entries()) {
        const response = await page.request.post("/api/intake-batches", {
          data: {
            item: {
              id,
              receiverName: "系统管理员",
              status: "pending_print",
              batchNo: `DATE-TREE-${stamp}-${index}`,
              iacuc: "Z2026001",
              supplier: "日期树供应商",
              pi: "日期树负责人",
              owner: "日期树实验负责人",
              roomId: "room-e2e-8014",
              roomName: "8014",
              intakeDate: dates[index],
              endDate: dates[index],
              quantity: 1,
              suggestedCardCount: 1,
              finalCardCount: 1,
              species: "mouse",
              cards: [],
            },
          },
        });
        expect(response.ok()).toBe(true);
      }
      await openAuditWorkspace(page, "intake-batches");
      const panel = await openTree(page, "日期");
      await expect(panel.getByRole("checkbox", { name: /2026年/ })).toBeVisible();
      await expandYear(panel);
      const monthly = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/intake-batches" && columnFilters(request).intakeDate?.length === 2,
      );
      await panel.getByRole("checkbox", { name: /10月/ }).click();
      expect(columnFilters(await monthly).intakeDate).toEqual(["2026-10-28", "2026-10-29"]);
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-0` })).toBeVisible();
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-1` })).toBeVisible();
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-2` })).toHaveCount(0);
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: "完成", exact: true }).press("Enter");
      const trigger = page.getByRole("button", { name: "筛选日期", exact: true });
      await expect(trigger).toBeFocused();

      const dayPanel = await openTree(page, "日期");
      await dayPanel.getByRole("button", { name: "清空", exact: true }).press("Enter");
      await expect(dayPanel).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-pressed", "false");
      await expect(dayPanel.getByRole("checkbox", { name: /2026年/ })).not.toBeChecked();
      await expandYear(dayPanel);
      await expandYear(dayPanel, "10月");
      const daily = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/intake-batches" &&
          columnFilters(request).intakeDate?.[0] === "2026-10-28",
      );
      await dayPanel.getByRole("checkbox", { name: /28日/ }).first().click();
      expect(columnFilters(await daily).intakeDate).toEqual(["2026-10-28"]);
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-1` })).toHaveCount(0);
      await expect(dayPanel).toBeVisible();
      await dayPanel.getByRole("checkbox", { name: "多选", exact: true }).check();
      const search = dayPanel.getByRole("searchbox");
      await search.fill("2025-10");
      const additionalDay = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/intake-batches" &&
          columnFilters(request).intakeDate?.includes("2025-10-28") === true,
      );
      await dayPanel.getByRole("checkbox", { name: /10月/ }).click();
      expect(columnFilters(await additionalDay).intakeDate?.sort()).toEqual(["2025-10-28", "2026-10-28"]);
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-0` })).toBeVisible();
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-2` })).toBeVisible();
      await search.fill("2026-10");
      await expect(dayPanel.getByRole("checkbox", { name: /28日/ })).toBeChecked();
      await search.press("Escape");
      await expect(dayPanel).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-2` })).toBeVisible();

      const pendingPanel = await openTree(page, "日期");
      await pendingPanel.getByRole("button", { name: "清空", exact: true }).press("Enter");
      const pending = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/intake-batches" && columnFilters(request).intakeDate?.[0] === "",
      );
      await pendingPanel.getByRole("checkbox", { name: /待定/ }).click();
      expect(columnFilters(await pending).intakeDate).toEqual([""]);
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-3` })).toContainText("待定");
      await expect(page.locator("tr", { hasText: `DATE-TREE-${stamp}-0` })).toHaveCount(0);
      await pendingPanel.getByRole("button", { name: "完成", exact: true }).click();
    } finally {
      for (const id of ids) await page.request.delete(`/api/intake-batches/${id}`);
    }
  },
);

test(
  "month and datetime column trees use mock options and preserve source values",
  compatibilityCase("date-source-values"),
  async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepareDateFilters(page);
    await openAuditWorkspace(page, "billing-quantity-saved");
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await installDateOptionMocks(page);

    const monthPanel = await openTree(page, "月份");
    await expandYear(monthPanel);
    const quantityMonth = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/quantity-sheets" && columnFilters(request).month?.[0] === "2026-10",
    );
    await monthPanel.getByRole("checkbox", { name: /10月/ }).click();
    expect(columnFilters(await quantityMonth).month).toEqual(["2026-10"]);
    await finishFilter(monthPanel);

    const timePanel = await openTree(page, "更新时间");
    await expect(timePanel.getByRole("checkbox", { name: /2026年/ })).toBeVisible();
    await expandYear(timePanel);
    await expandYear(timePanel, "10月");
    const quantityTime = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/quantity-sheets" &&
        columnFilters(request).updatedAt?.includes(timestamps[0]),
    );
    await timePanel.getByRole("checkbox", { name: /^28日/ }).click();
    expect(columnFilters(await quantityTime).updatedAt).toEqual(timestamps);
    await finishFilter(timePanel);

    await openNavigationEntry(page, "结算管理", "结算列表");
    const settlementPanel = await openTree(page, "结算月份");
    await expandYear(settlementPanel);
    const settlement = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/settlement-candidates" &&
        columnFilters(request).month?.[0] === "2026-10",
    );
    await settlementPanel.getByRole("checkbox", { name: /10月/ }).click();
    expect(columnFilters(await settlement).month).toEqual(["2026-10"]);
    await finishFilter(settlementPanel);

    await openNavigationEntry(page, "技术服务费管理", "已保存技术服务明细");
    const servicePanel = await openTree(page, "月份");
    await expandYear(servicePanel);
    const service = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/technical-services/sheets" &&
        columnFilters(request).month?.[0] === "2026-10",
    );
    await servicePanel.getByRole("checkbox", { name: /10月/ }).click();
    expect(columnFilters(await service).month).toEqual(["2026-10"]);
    await finishFilter(servicePanel);

    await openWorkflowCenter(page);
    const workflowPanel = await openTree(page, "结算月份");
    await expandYear(workflowPanel);
    const workflow = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/billing-workflows" && columnFilters(request).month?.[0] === "2026-10",
    );
    await workflowPanel.getByRole("checkbox", { name: /10月/ }).click();
    expect(columnFilters(await workflow).month).toEqual(["2026-10"]);
    await finishFilter(workflowPanel);

    await page.getByRole("menuitem", { name: /帮助与反馈/ }).click();
    const feedbackPanel = await openTree(page, "提出时间");
    await expandYear(feedbackPanel);
    await expandYear(feedbackPanel, "10月");
    const feedback = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/feedback" &&
        columnFilters(request).createdAt?.includes(timestamps[0]),
    );
    await feedbackPanel.getByRole("checkbox", { name: /^28日/ }).click();
    const request = await feedback;
    expect(columnFilters(request).createdAt).toEqual(timestamps);
    expect((await request.response())?.ok()).toBe(true);
    await expect(page.getByRole("button", { name: "清空筛选", exact: true })).toBeVisible();
    await expect(feedbackPanel).toBeInViewport({ ratio: 1 });
    await testInfo.attach("feedback-date-filter", { body: await page.screenshot(), contentType: "image/png" });
    await finishFilter(feedbackPanel);
  },
);

test(
  "date filter tree stays contained and keyboard-operable across the supported viewports",
  compatibilityCase("date-tree-keyboard"),
  async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await prepareDateFilters(page);
    await page.route("**/api/filter-options?*", (route) =>
      route.fulfill({
        json: {
          items: [
            { value: "2026-10-28", label: "2026-10-28", count: 2 },
            { value: "2026-10-29", label: "2026-10-29", count: 1 },
          ],
        },
      }),
    );
    await openAuditWorkspace(page, "intake-batches");
    for (const [width, height] of [
      [1440, 900],
      [1180, 900],
      [760, 900],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: width === 844 ? "reduce" : "no-preference" });
      const trigger = page.getByRole("button", { name: "筛选日期", exact: true });
      const mobile = width === 760;
      const panel = await openTree(page, "日期", mobile);
      await panel.getByRole("button", { name: "清空", exact: true }).press("Enter");
      if (mobile) await expect(panel.getByRole("button", { name: "应用", exact: true })).toBeEnabled();
      else await expect(trigger).toHaveAttribute("aria-pressed", "false");
      const tree = panel.getByRole("tree");
      await tree.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowLeft");
      await expect(panel.getByRole("treeitem", { name: /^2026年/ })).toHaveAttribute("aria-expanded", "false");
      await expect(panel.locator(".ant-tree-treenode-motion")).toHaveCount(0);
      await page.keyboard.press("ArrowRight");
      await expect(panel.getByRole("treeitem", { name: /^2026年/ })).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Space");
      await expect(panel.getByRole("checkbox", { name: /^2026年/ })).toBeChecked();
      await expect(panel.locator(".ant-tree-treenode-motion")).toHaveCount(0);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect(panel.getByRole("treeitem", { name: /^10月/ })).toHaveAttribute("aria-expanded", "true");
      await expect(panel.locator(".ant-tree-treenode-motion")).toHaveCount(0);
      await expect(panel.getByRole("checkbox", { name: /^29日/ })).toBeChecked();
      const geometry = await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: innerWidth,
          height: innerHeight,
          display: getComputedStyle(element).display,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(width);
      expect(geometry.top).toBeGreaterThanOrEqual(0);
      expect(geometry.bottom).toBeLessThanOrEqual(height);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
      if (width === 844) {
        await expect(panel.getByRole("button", { name: "完成", exact: true })).toBeInViewport({ ratio: 1 });
      }
      const checkboxOffset = await panel.getByRole("treeitem", { name: /^10月/ }).evaluate((element) => {
        const checkbox = element.querySelector(".ant-tree-checkbox")!.getBoundingClientRect();
        const title = element.querySelector(".table-date-filter-title")!.getBoundingClientRect();
        return Math.abs(checkbox.top + checkbox.height / 2 - title.top - title.height / 2);
      });
      expect(checkboxOffset).toBeLessThanOrEqual(1);
      await testInfo.attach(`date-filter-geometry-${width}`, {
        body: JSON.stringify(geometry),
        contentType: "application/json",
      });
      await testInfo.attach(`date-filter-${width}`, { body: await page.screenshot(), contentType: "image/png" });
      if (width === 1440) {
        const axe = await new AxeBuilder({ page }).include('[data-ui="data-table-filter"]').analyze();
        expect(axe.violations.filter((issue) => issue.impact === "serious" || issue.impact === "critical")).toEqual([]);
      }
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
      if (mobile) {
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
        await expect(trigger).toContainText("日期 · 2");
      } else await expect(trigger).toHaveAttribute("aria-pressed", "true");
    }
  },
);
