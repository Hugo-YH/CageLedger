import { compatibilityCase } from "./compatibilityCases";
import { openAuthenticatedAuditPage } from "./auditSession";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type axe from "axe-core";

import { expect, openQuantityEntry, openSettingsView, openWorkflowCenter, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function expectNoSeriousViolations(page: Page) {
  // Re-scan the current DOM on every navigation, but inject axe only on the
  // first scan of a document. AxeBuilder handles any cross-origin frames.
  const singleDocument = page.frames().length === 1;
  const options = { resultTypes: ["violations"] } satisfies axe.RunOptions;
  const inPage = singleDocument
    ? await page.evaluate(async (options) => {
        const engine = (window as Window & { axe?: typeof axe }).axe;
        return engine ? (await engine.run(document, options)).violations : null;
      }, options)
    : null;
  const findings =
    inPage ?? (await new AxeBuilder({ page }).setLegacyMode(singleDocument).options(options).analyze()).violations;
  if (singleDocument) expect(page.frames()).toHaveLength(1);
  const violations = findings.filter((item) => item.impact === "critical" || item.impact === "serious");
  expect(violations, violations.map((item) => `${item.id}: ${item.help}`).join("\n")).toEqual([]);
}

async function login(page: Page) {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
}

test("login and dashboard have no serious accessibility violations", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await expectNoSeriousViolations(page);
  await login(page);
  await expectNoSeriousViolations(page);
});

test(
  "intake and quantity entry forms retain accessible semantics",
  compatibilityCase("entry-accessibility"),
  async ({ page }) => {
    await openAuthenticatedAuditPage(page, { realAnnouncements: true, initialView: "intake-entry" });
    await expect(page.getByRole("heading", { name: "接收笼卡", exact: true, level: 2 })).toBeVisible();
    await expectNoSeriousViolations(page);

    await openQuantityEntry(page);
    await expect(page.getByRole("heading", { name: "录入数量统计表", exact: true, level: 2 })).toBeVisible();
    await expectNoSeriousViolations(page);
  },
);

test(
  "core workspaces and dialogs retain accessible semantics",
  compatibilityCase("core-accessibility"),
  async ({ page }) => {
    await openAuthenticatedAuditPage(page, { realAnnouncements: true, initialView: "workflow-center" });
    await expect(page.getByRole("heading", { name: "单据跟踪", exact: true, level: 2 })).toBeVisible();
    await expectNoSeriousViolations(page);

    await openSettingsView(page, "房间管理");
    const openRoomEditor = page.getByRole("button", { name: "新增饲养间", exact: true });
    // Keyboard entry has a focused return target in every engine; WebKit mouse
    // clicks intentionally do not focus native buttons.
    await openRoomEditor.focus();
    await openRoomEditor.press("Enter");
    const dialog = page.getByRole("dialog", { name: "新增饲养间" });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
    await expectNoSeriousViolations(page);
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "取消", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(openRoomEditor).toBeFocused();

    await openSettingsView(page, "关于系统");
    await expect(page.getByRole("heading", { name: "系统状态", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("button", { name: "刷新状态", exact: true })).toBeVisible();
    await expectNoSeriousViolations(page);
  },
);

test("populated workflow tags and hidden measuring rows remain accessible in both themes", async ({ page }) => {
  await login(page);
  await page.route("**/api/billing-workflows?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "accessible-archived",
            month: "2026-09",
            pi: "可读性检查",
            iacucs: ["E2E-AA"],
            manager: "系统管理员",
            totalAmount: 20,
            workflowStatus: "statement_archived",
            signedStatementReturned: true,
            reimbursementFormReturned: true,
          },
        ],
        page: { total: 1, offset: 0, limit: 10 },
      },
    }),
  );
  await openWorkflowCenter(page);
  await expect(page.getByText("结算单 已交回", { exact: true })).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await expectNoSeriousViolations(page);
  }
});

test("public surfaces remain readable on phones in light and dark themes", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/public/cage-card/THEME", (route) =>
    route.fulfill({
      json: { item: { qrId: "THEME", batchNo: "笼卡主题检查", statusLabel: "已入驻", pi: "张三", animalCount: 5 } },
    }),
  );
  for (const [path, name] of [
    ["/", "portal"],
    ["/app", "login"],
    ["/c/THEME", "public-scan"],
  ] as const) {
    await page.goto(path);
    // Each surface must also react to a system theme change without a reload.
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      if (name === "portal") await expect(page.getByRole("link", { name: "进入系统" }).first()).toBeVisible();
      if (name === "login") await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
      if (name === "public-scan") await expect(page.getByText(/^数量\s*5 只$/)).toBeVisible();
      await expectNoSeriousViolations(page);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${colorScheme}.png`), animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    }
  }
});
