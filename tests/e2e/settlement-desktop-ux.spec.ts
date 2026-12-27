import { compatibilityCase } from "./compatibilityCases";
import { openAuthenticatedAuditPage } from "./auditSession";
import { contrastFromLayers } from "./uiAudit";
import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { expect, openNavigationEntry, openWorkflowCenter, test } from "./fixtures";

async function mockCandidates(page: Page, count = 12) {
  const items = Array.from({ length: count }, (_, index) => ({
    id: `safe-candidate-${index}`,
    month: "2026-09",
    pi: `合成结算负责人 ${String(index + 1).padStart(2, "0")}`,
    iacucs: ["TEST-2026-001", "TEST-2026-002", "TEST-2026-003"],
    manager: "合成登记员",
    totalAmount: 1234.56 + index * 100,
    hasWorkflow: false,
    workflowStatus: "statement_sent",
  }));
  let lastQuery = new URLSearchParams();
  await page.route("**/api/settlement-candidates?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    lastQuery = params;
    const filters = JSON.parse(params.get("columnFilters") || "{}") as Record<string, string[]>;
    const filtered = items.filter((item) => !filters.pi?.length || filters.pi.includes(item.pi));
    if (params.get("sortKey") === "pi") {
      filtered.sort((a, b) => a.pi.localeCompare(b.pi) * (params.get("sortDir") === "desc" ? -1 : 1));
    }
    const limit = Number(params.get("limit"));
    expect([5, 10, 20, 50, 100]).toContain(limit);
    const offset = Number(params.get("offset") || 0);
    return route.fulfill({
      json: {
        items: filtered.slice(offset, offset + limit),
        page: { total: filtered.length, limit, offset },
        filterOptions: {},
      },
    });
  });
  await page.route("**/api/settlement-candidates/filter-options?*", (route) =>
    route.fulfill({ json: { items: items.map((item) => ({ value: item.pi, label: item.pi, count: 1 })) } }),
  );
  await page.route("**/api/billing-workflows?*", (route) =>
    route.fulfill({ json: { items, page: { total: items.length, limit: 20, offset: 0 } } }),
  );
  return { items, lastQuery: () => lastQuery };
}

async function startSettlement(page: Page) {
  await openAuthenticatedAuditPage(page, { initialView: "billing-settlement", realAnnouncements: true });
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "结算列表", exact: true })).toBeVisible();
}

async function openSettlement(page: Page) {
  await openNavigationEntry(page, "结算管理", "结算列表");
  await expect(page.getByRole("heading", { name: "结算列表", exact: true })).toBeVisible();
}

test(
  "settlement desktop restores context and discards selections across navigation",
  compatibilityCase("settlement-context"),
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const data = await mockCandidates(page);
    await startSettlement(page);
    const panel = page.getByRole("region", { name: "结算管理列表", exact: true });
    await page.getByRole("button", { name: /^列设置/ }).press("Enter");
    const compact = page.getByRole("radio", { name: "紧凑", exact: true });
    await compact.press("Space");
    await expect(compact).toBeChecked();
    await compact.press("Escape");
    await page.getByRole("button", { name: "项目负责人姓名，点击切换排序", exact: true }).press("Enter");
    await page.getByLabel("每页显示条数").click();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ant-pagination-options")).toContainText("5 条/页");
    await expect(panel.locator(".ant-table-tbody > tr[data-row-key]")).toHaveCount(5);
    await expect(panel).toHaveAttribute("aria-busy", "false");
    // A shrinking table moves the pager while the size popup is leaving.
    await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
    const next = page.getByRole("button", { name: "下一页", exact: true });
    await expect(next).toBeEnabled();
    await next.scrollIntoViewIfNeeded();
    await next.click();
    await expect.poll(() => data.lastQuery().get("offset")).toBe("5");
    await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
    const checkbox = page.getByRole("checkbox", { name: "选择 合成结算负责人 06 2026-09 结算项", exact: true });
    await checkbox.check();
    await page.getByRole("menuitem", { name: /总览/ }).click();
    await expect(panel).toBeHidden();
    await openSettlement(page);
    await expect(checkbox).not.toBeChecked();
    await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
    await expect(page.locator(".ant-pagination-options")).toContainText("5 条/页");
    await expect(page.locator(".ant-table-small").first()).toBeVisible();
    expect(data.lastQuery().get("sortKey")).toBe("pi");
    expect(data.lastQuery().get("sortDir")).toBe("asc");
    await page.getByRole("button", { name: "筛选项目负责人姓名", exact: true }).click();
    const filter = page.locator(".table-filter-panel:visible");
    const ownerFilter = filter.getByRole("checkbox", { name: /合成结算负责人 12/ });
    await ownerFilter.press("Space");
    await expect(ownerFilter).toBeChecked();
    await filter.getByRole("button", { name: "完成", exact: true }).press("Enter");
    await expect(page.getByLabel("已应用筛选")).toContainText("负责人：合成结算负责人 12");
    await page.getByRole("menuitem", { name: /总览/ }).click();
    await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
    await openSettlement(page);
    await expect(page.getByLabel("已应用筛选")).toContainText("负责人：合成结算负责人 12");
    await expect(page.locator(".ant-pagination-item-active")).toHaveText("1");
    await page.getByRole("button", { name: "清除全部筛选", exact: true }).click();
    await expect(panel.locator(".ant-table-tbody > tr[data-row-key]")).toHaveCount(5);
  },
);

test(
  "settlement desktop partial batch failure retains only failures for confirmed retry",
  compatibilityCase("settlement-partial-retry"),
  async ({ page }) => {
    // Include an unselected row alongside one success and one conflict.
    const data = await mockCandidates(page, 3);
    const writes: string[] = [];
    await page.route("**/api/billing-statements/generate-by-pi", (route) => {
      const body = route.request().postDataJSON() as { pi: string };
      writes.push(body.pi);
      if (body.pi === data.items[1].pi && writes.filter((pi) => pi === body.pi).length === 1) {
        return route.fulfill({ status: 409, json: { error: "合成冲突，请核对后重试" } });
      }
      return route.fulfill({ json: { statement: { pi: body.pi, month: "2026-09", totalAmount: 1234.56 }, lines: [] } });
    });
    await startSettlement(page);
    const first = page.getByRole("checkbox", { name: `选择 ${data.items[0].pi} 2026-09 结算项`, exact: true });
    const second = page.getByRole("checkbox", { name: `选择 ${data.items[1].pi} 2026-09 结算项`, exact: true });
    await first.check();
    await second.check();
    await page.getByRole("button", { name: "批量发起结算", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "批量发起结算流程", exact: true });
    // Firefox may expose the dialog before its enter transform reaches the final geometry.
    await expect(confirm).not.toHaveClass(/ant-zoom-(?:appear|enter)(?:[-\s]|$)/);
    await confirm.getByRole("button", { name: "发起 2 个流程", exact: true }).click();
    await expect(page.getByText(/已发起 1 个结算流程；1 个未完成/)).toBeVisible();
    await expect(page.getByText(/合成冲突，请核对后重试/)).toBeVisible();
    await expect(confirm).toBeHidden();
    await expect(first).not.toBeChecked();
    await expect(second).toBeChecked();
    await expect(page.getByRole("group", { name: "结算批量操作", exact: true })).toContainText(
      "已选 1 项：饲养费 1 项、技术服务费 0 项",
    );
    expect(writes).toEqual([data.items[0].pi, data.items[1].pi]);
    await page.getByRole("button", { name: "发起结算流程", exact: true }).click();
    await expect(confirm).not.toHaveClass(/ant-zoom-(?:appear|enter)(?:[-\s]|$)/);
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await expect(confirm).toBeHidden();
    expect(writes).toHaveLength(2);
    await page.getByRole("button", { name: "发起结算流程", exact: true }).click();
    await expect(confirm).not.toHaveClass(/ant-zoom-(?:appear|enter)(?:[-\s]|$)/);
    // Ant can retain the leaving loading icon in the accessible name after reuse.
    const retry = confirm.getByRole("button", { name: /发起 1 个流程$/ });
    await expect(retry).not.toHaveClass(/ant-btn-loading/);
    await retry.click();
    await expect(page.getByRole("status").filter({ hasText: "结算流程已批量发起" })).toContainText(
      "已发起 1 个结算流程。",
    );
    expect(writes).toEqual([data.items[0].pi, data.items[1].pi, data.items[1].pi]);
    await expect(second).not.toBeChecked();
  },
);

for (const width of [1180, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    test(
      `desktop tables expose all columns through horizontal scrolling ${width} ${theme}`,
      compatibilityCase(`settlement-columns-${width}-${theme}`),
      async ({ page }, info) => {
        await openAuthenticatedAuditPage(page, { realAnnouncements: true });
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await mockCandidates(page);
        const evidence = [];
        for (const view of ["settlement", "workflow"] as const) {
          if (view === "settlement") await openSettlement(page);
          else await openWorkflowCenter(page);
          const panel = page.getByRole("region", {
            name: view === "settlement" ? "结算管理列表" : "结算流程列表",
            exact: true,
          });
          await expect(panel.locator(".ant-table-tbody > tr[data-row-key]").first()).toBeVisible();
          await panel.locator(".ant-table-body, .ant-table-content").evaluate(async (content) => {
            content.scrollLeft = content.scrollWidth - content.clientWidth;
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          });
          const amountHeader = panel.getByRole("columnheader", { name: /金额/ });
          await amountHeader.hover();
          await expect(amountHeader.getByRole("button", { name: /筛选/ })).toHaveCSS("opacity", "1");
          const geometry = await panel.evaluate((element) => {
            const content = element.querySelector<HTMLElement>(".ant-table-body, .ant-table-content")!;
            const headers = [...element.querySelectorAll<HTMLElement>("thead th")];
            const amount = headers.find((header) => header.innerText.includes("金额"))!;
            const actions = headers.find((header) => header.innerText === "操作")!;
            const text = document.querySelector<HTMLElement>("[aria-label='列表总数']")!;
            const icon = amount.querySelector<HTMLElement>(".table-filter-button .anticon")!;
            const colors = (target: HTMLElement) => {
              const layers = [];
              for (let node: HTMLElement | null = target; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                layers.push({ color: style.color, background: style.backgroundColor, opacity: style.opacity });
              }
              return layers;
            };
            return {
              viewport: innerWidth,
              pageWidth: document.documentElement.scrollWidth,
              scrollWidth: content.scrollWidth,
              clientWidth: content.clientWidth,
              scrollLeft: content.scrollLeft,
              amount: amount.getBoundingClientRect().toJSON(),
              actions: actions.getBoundingClientRect().toJSON(),
              table: content.getBoundingClientRect().toJSON(),
              secondaryText: colors(text),
              filterIcon: colors(icon),
            };
          });
          expect(geometry.pageWidth).toBeLessThanOrEqual(width);
          if (view === "workflow" && width === 1440) {
            expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
          }
          expect(geometry.amount.left).toBeGreaterThanOrEqual(geometry.table.left - 1);
          expect(geometry.amount.right).toBeLessThanOrEqual(geometry.actions.left + 1);
          expect(geometry.actions.right).toBeLessThanOrEqual(geometry.table.right + 1);
          expect(geometry.actions.left).toBeGreaterThanOrEqual(geometry.table.left);
          const secondaryContrast = contrastFromLayers(geometry.secondaryText);
          const filterContrast = contrastFromLayers(geometry.filterIcon);
          expect(secondaryContrast).toBeGreaterThanOrEqual(4.5);
          expect(filterContrast).toBeGreaterThanOrEqual(3);
          evidence.push({ view, width, theme, ...geometry, secondaryContrast, filterContrast });
        }
        const path = info.outputPath("table-geometry-and-colors.json");
        await writeFile(path, JSON.stringify(evidence, null, 2));
        await info.attach("table geometry and computed colors", { path, contentType: "application/json" });
      },
    );
  }
}

test("settlement identifiers wrap at minimum column width and long lists still expand", async ({ page }) => {
  await openAuthenticatedAuditPage(page, { realAnnouncements: true });
  const data = await mockCandidates(page);
  data.items[0].iacucs = ["WWWWWWWWWW"];
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettlement(page);
  const list = page.locator(".settlement-candidate-list");
  const rows = list.locator("tr.ant-table-row");
  const slider = list.getByRole("slider", { name: "调整IACUC列宽" });
  const short = rows.first().getByText("WWWWWWWWWW", { exact: true });
  await expect(short).toBeVisible();
  for (let i = 0; i < 6; i++) await slider.press("ArrowLeft");
  await expect(slider).toBeFocused();
  await expect(slider).toHaveAttribute("aria-valuenow", "40");
  await expect
    .poll(() =>
      short.evaluate((node) => {
        const cell = node.closest("td")!;
        return (
          node.getClientRects().length > 1 &&
          cell.scrollWidth <= cell.clientWidth + 1 &&
          cell.scrollHeight <= cell.clientHeight + 1
        );
      }),
    )
    .toBe(true);
  const long = rows.nth(1);
  await long.getByText("展开", { exact: true }).click();
  await expect(long).toContainText(data.items[1].iacucs.join("、"));
});
