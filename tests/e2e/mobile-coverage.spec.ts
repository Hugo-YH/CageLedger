import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { SETTINGS_NAVIGATION_GROUPS } from "../../src/react/features/shell/workspaceNavigation";
import { canOpenWorkspaceView, WORKSPACE_VIEW_MODULES, type WorkspaceView } from "../../src/react/state/workspaceViews";
import { expect, openSettingsView, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { coverageProbe, measureScroll } from "./mobileCoverageProbe";

const entries: [WorkspaceView, string][] = [
  ["dashboard", "总览"],
  ["billing-quantity-saved", "已保存数量统计表"],
  ["billing-quantity-entry", "录入数量统计表"],
  ["billing-settlement", "结算列表"],
  ["workflow-center", "单据跟踪"],
  ["billing-monthly-summary", "汇总导出"],
  ["technical-service-entry", "录入技术服务明细"],
  ["technical-service-saved", "已保存技术服务明细"],
  ["intake-entry", "预约消息识别"],
  ["intake-batches", "待接收批次"],
  ["cage-card-scanner", "二维码扫描"],
  ["reception-list", "接收列表"],
  ["quarantine-batches", "检疫批次"],
  ["quarantine-parasite", "寄生虫检测"],
  ["quarantine-elisa", "ELISA检测"],
  ["quarantine-pcr", "PCR检测"],
  ["quarantine-reports", "检疫报告"],
  ["cages", "笼位管理"],
  ["animal-inspection-entry", "动物巡检"],
  ["animal-inspection-findings", "异常处置"],
  ["animal-inspection-records", "巡检记录"],
  ["animal-inspection-standards", "巡检标准"],
  ["feedback", "帮助与反馈"],
];
const settings = SETTINGS_NAVIGATION_GROUPS.flatMap((group) => group.items);
for (const { view, label } of settings) entries.push([view, label]);
const retained: [WorkspaceView, string][] = [
  ["technical-service-settlement", "历史技术服务结算入口"],
  ["billing-cage-map", "历史笼位计费入口"],
];
const mobile = { width: 390, height: 844 };
const more = ".ant-mobile-navigation-sheet";
async function ready(page: Page) {
  await page.locator(more).waitFor({ state: "hidden" });
  await page.locator('[data-ui="workspace"]').waitFor({ state: "visible" });
  await page.locator('[data-ui="page-skeleton"]:visible').first().waitFor({ state: "hidden" });
  // Deferred charts outside the scrollport stay mounted as placeholders until first intersection.
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".ant-dashboard-chart-loading")].every((node) => {
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return !node.contains(document.elementFromPoint(x, y));
    }),
  );
  await page
    .locator('[data-ui="workspace"] :is(.app-command-bar-title-page,.adm-nav-bar-title,h1,h2):visible')
    .first()
    .waitFor({ state: "visible" });
}
async function navigate(page: Page, view: WorkspaceView, label: string) {
  if (settings.some((item) => item.view === view)) await openSettingsView(page, label);
  else if (view === "cages" || view === "dashboard")
    await page.getByRole("tab", { name: view === "cages" ? "笼位" : "总览", exact: true }).click();
  else {
    await page.getByRole("tab", { name: "更多", exact: true }).click();
    await page.locator(more).getByRole("button", { name: label, exact: true }).click();
  }
  await page.waitForFunction(
    (expected) => JSON.parse(localStorage.getItem("cageledger.ui.v2") || "{}").activeView === expected,
    view,
  );
  await ready(page);
}

// The fictional dataset must never enter the default shared regression suite.
// UI_MOBILE_CAPTURE=1 npm run test:e2e -- tests/e2e/mobile-coverage.spec.ts --no-reuse
if (process.env.UI_MOBILE_CAPTURE === "1") {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(210_000);
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(30_000);
    await page.setViewportSize(mobile);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  });

  test("mobile coverage public", async ({ page }, info) => {
    const { snap } = coverageProbe(page, info, "public");
    await page.goto("/");
    await page.getByRole("link", { name: "进入系统" }).first().waitFor();
    await snap("project-home", "项目主页");
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).waitFor();
    await snap("login", "登录");
    await page.goto("/c/UNKNOWN-E2E");
    await page.getByText("UNKNOWN-E2E", { exact: true }).waitFor();
    await snap("public-missing", "扫码无记录");
    await page.route("**/api/public/cage-card/DEMO-E2E", (route) =>
      route.fulfill({
        json: {
          item: {
            qrId: "DEMO-E2E",
            batchNo: "示例接收批次",
            animalCount: 4,
            statusLabel: "已入驻",
            species: "mouse",
            roomName: "小鼠饲养间",
          },
        },
      }),
    );
    await page.goto("/scan/cage-card/DEMO-E2E");
    await page.getByText("示例接收批次", { exact: true }).first().waitFor();
    await snap("public-scan", "公开扫码（模拟响应）");
  });

  for (const role of ["admin", "staff", "lock"] as const) {
    test("mobile coverage " + role, async ({ page }, info) => {
      expect([...entries, ...retained].map(([view]) => view).sort()).toEqual(
        Object.keys(WORKSPACE_VIEW_MODULES).sort(),
      );
      await prepareCoverage(page, role);
      const { snap, failed } = coverageProbe(page, info, role);
      await page.goto("/app");
      await page.getByRole("tab", { name: "更多", exact: true }).waitFor();
      await ready(page);
      const user = { role: role === "admin" ? "admin" : "room_admin", billingLockAllowed: role === "lock" } as const;
      for (const [view, label] of entries) {
        if (!canOpenWorkspaceView(view, user)) continue;
        if (role === "lock" && !["billing-settlement", "billing-monthly-summary", "workflow-center"].includes(view))
          continue;
        try {
          if (view !== "dashboard") await navigate(page, view, label);
          await snap(view, label);
        } catch (error) {
          failed(view, error);
          await page.reload();
          await ready(page);
        }
      }
      if (role === "lock") return;
      await page.getByRole("tab", { name: "更多", exact: true }).click();
      await page.locator(more).waitFor();
      if (role === "staff") {
        for (const text of ["汇总导出", "工作人员管理", "AI 助手设置", "业务入口设置"])
          await expect.soft(page.locator(more).getByText(text, { exact: true })).toHaveCount(0);
      }
      await snap("navigation", "更多功能");
      await page.locator(more).getByRole("button", { name: "关闭", exact: true }).click();
      await page.locator(more).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
      await page.getByRole("textbox", { name: "业务查询问题" }).waitFor();
      await snap("assistant", "智能助手");
      if (role === "admin") {
        for (const [view, label] of retained) {
          await page.evaluate(
            (activeView) => localStorage.setItem("cageledger.ui.v2", JSON.stringify({ activeView })),
            view,
          );
          await page.reload();
          await ready(page);
          await snap(view, label);
        }
        await page.route("**/api/release-announcements", (route) =>
          route.fulfill({ json: { acknowledgedVersions: [] } }),
        );
        await page.reload();
        await page.getByRole("button", { name: "我知道了", exact: true }).waitFor();
        await snap("release", "系统更新");
      }
    });
  }

  test("mobile coverage scroll repeats after layout settles", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    await page.goto("/app");
    await page.getByRole("tab", { name: "更多", exact: true }).waitFor();
    await ready(page);
    await navigate(page, "billing-quantity-saved", "已保存数量统计表");
    const list = page.locator(".quantity-saved-panel").first();
    const results = [];
    for (const [width, height] of [
      [375, 812],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("tab", { name: "更多", exact: true }).waitFor({ state: width < 768 ? "visible" : "hidden" });
      await ready(page);
      await expect(list.getByText("Z2099125", { exact: true }).first()).toBeVisible();
      if (width >= 768) {
        // Ten rows now fit in the desktop viewport. Measure the same 20-row workload as the desktop probe.
        const rows = list.locator("tr.ant-table-row");
        await expect(rows).toHaveCount(10);
        await page.getByLabel("每页显示条数", { exact: true }).first().click();
        await page.getByRole("option", { name: "20 条/页", exact: true }).click();
        await expect(rows).toHaveCount(20);
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      // Keep the first pass separate so initial reflow does not bias the repeat measurements.
      const first = await measureScroll(list);
      const samples = [];
      for (let i = 0; i < 5; i++) samples.push(await measureScroll(list));
      expect(samples.every((sample) => sample.distance > 0 && sample.frames === 32)).toBe(true);
      results.push({ width, height, records: width >= 768 ? 20 : 10, first, samples });
    }
    await writeFile(info.outputPath("scroll-repeats.json"), JSON.stringify(results, null, 2));
  });

  test("mobile coverage widths", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = coverageProbe(page, info, "widths");
    await page.goto("/app");
    await page.getByRole("tab", { name: "更多", exact: true }).waitFor();
    await ready(page);
    for (const [view, label] of entries.slice(0, 4)) {
      if (view !== "dashboard") await navigate(page, view, label);
      for (const [width, height] of [
        [320, 640],
        [375, 812],
        [430, 932],
        [667, 375],
        [760, 900],
        [768, 1024],
        [844, 390],
        [1180, 900],
        [1440, 900],
      ]) {
        await page.setViewportSize({ width, height });
        await page
          .getByRole("tab", { name: "更多", exact: true })
          .waitFor({ state: width < 768 ? "visible" : "hidden" });
        await ready(page);
        await snap(view, label);
      }
      await page.setViewportSize(mobile);
      await page.getByRole("tab", { name: "更多", exact: true }).waitFor();
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator('html[data-theme="dark"]').waitFor();
    await snap("dark-settlement", "深色结算");
  });
}
