import type { Page } from "@playwright/test";
import { SETTINGS_NAVIGATION_GROUPS } from "../../src/react/features/shell/workspaceNavigation";
import { canOpenWorkspaceView, WORKSPACE_VIEW_MODULES, type WorkspaceView } from "../../src/react/state/workspaceViews";
import { expect, openNavigationEntry, openSettlementNavigation, openSettingsView, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { desktopCoverageProbe, measureDesktopList } from "./desktopCoverageProbe";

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
const desktop = { width: 1440, height: 900 };
const menu = ".ant-main-menu";
async function ready(page: Page) {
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
  const groups: Record<string, string> = {
    intake: "笼卡管理",
    cage: "笼卡管理",
    reception: "接收管理",
    quarantine: "检疫管理",
    animal: "动物管理",
    technical: "技术服务费管理",
    billing: "饲养费管理",
    workflow: "结算管理",
  };
  const group =
    view === "billing-settlement" || view === "billing-monthly-summary" ? "结算管理" : groups[view.split("-")[0]];
  if (settings.some((item) => item.view === view)) await openSettingsView(page, label);
  else if (group) await openNavigationEntry(page, group, label);
  else
    await page
      .locator(menu)
      .getByRole("menuitem", { name: new RegExp(label) })
      .click();
  await page.waitForFunction(
    (expected) => JSON.parse(localStorage.getItem("cageledger.ui.v2") || "{}").activeView === expected,
    view,
  );
  await ready(page);
}

// The fictional dataset must never enter the default shared regression suite.
// UI_DESKTOP_CAPTURE=1 npm run test:e2e -- tests/e2e/desktop-coverage.spec.ts --no-reuse
if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(210_000);
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(30_000);
    await page.setViewportSize(desktop);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  });

  test("desktop coverage public", async ({ page }, info) => {
    const { snap } = desktopCoverageProbe(page, info, "public");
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
    test("desktop coverage " + role, async ({ page }, info) => {
      expect([...entries, ...retained].map(([view]) => view).sort()).toEqual(
        Object.keys(WORKSPACE_VIEW_MODULES).sort(),
      );
      await prepareCoverage(page, role);
      const { snap, failed } = desktopCoverageProbe(page, info, role);
      await page.goto("/app");
      await page.locator(menu).waitFor();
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
      await openSettlementNavigation(page);
      if (role === "staff") {
        for (const text of ["汇总导出", "工作人员管理", "AI 助手设置", "业务入口设置"])
          await expect.soft(page.locator(menu).getByText(text, { exact: true })).toHaveCount(0);
      }
      await snap("navigation", "主导航");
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
          if (view === "technical-service-settlement") {
            await page.locator(".settlement-candidate-list tr.ant-table-row").first().waitFor();
          } else {
            await expect(page.getByRole("status").filter({ hasText: "暂未启用" })).toBeVisible();
          }
          await snap(view, label);
          if (view === "billing-cage-map") {
            await page.getByRole("button", { name: "查看已保存数量统计表", exact: true }).click();
            await page.locator(".quantity-saved-list tr.ant-table-row").first().waitFor();
          } else {
            await page.getByRole("button", { name: "预览结算单", exact: true }).first().click();
            await expect(page.locator('iframe[title="结算单预览"]')).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(page.locator('iframe[title="结算单预览"]')).toHaveCount(0);
          }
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

  test("business lists group identifiers, amounts and progress before row actions", async ({ page }, info) => {
    const leading: Partial<Record<WorkspaceView, string[]>> = {
      "billing-quantity-saved": [
        "月份",
        "房间",
        "项目负责人",
        "实验负责人",
        "IACUC",
        "到期日",
        "登记人员",
        "更新时间",
        "状态",
        "操作",
      ],
      "technical-service-saved": ["月份", "项目负责人", "IACUC", "服务项目", "计费数量", "金额（元）", "状态"],
      "billing-settlement": ["结算月份", "项目负责人姓名", "IACUC", "费用类型", "金额", "结算状态", "登记人员", "操作"],
      "workflow-center": [
        "费用类型",
        "结算月份",
        "项目负责人",
        "IACUC",
        "结算金额",
        "办理进度",
        "归档",
        "结算单",
        "报销单",
        "登记人员",
        "操作",
      ],
      "intake-batches": [
        "日期",
        "房间",
        "采购单号",
        "批次编号",
        "项目负责人",
        "实验负责人",
        "品系",
        "数量",
        "购买单位",
        "状态",
        "操作",
      ],
      "reception-list": [
        "接收日期",
        "采购单号",
        "批次编号",
        "项目负责人",
        "实验负责人",
        "品系",
        "数量",
        "购买单位",
        "合格证状态",
        "操作",
      ],
      "quarantine-batches": ["接收日期", "到货批次", "课题组", "检疫状态"],
      "animal-inspection-records": ["饲养间", "评估模块", "异常", "状态"],
      "animal-inspection-findings": ["饲养间", "位置", "动物标识", "评估模块", "异常项目", "状态"],
      feedback: ["编号", "反馈内容", "类型", "模块", "状态", "同步"],
      logs: ["发生时间", "操作人", "操作类型", "操作记录"],
    };
    const viewport = { width: 1280, height: 720 };
    await page.setViewportSize(viewport);
    await prepareCoverage(page, "admin");
    const { snap } = desktopCoverageProbe(page, info, "columns");
    await page.goto("/app");
    await ready(page);
    for (const [view, label] of entries) {
      const expected = leading[view];
      if (!expected) continue;
      await navigate(page, view, label);
      const headers = page.locator('[data-ui="workspace"] .app-data-table thead th:visible');
      await headers.first().waitFor();
      const names = (await headers.allInnerTexts()).map((text) => text.trim()).filter(Boolean);
      expect.soft(names.slice(0, expected.length), label).toEqual(expected);
      await snap(view, label);
      if (view === "intake-batches") {
        const room = page.locator(".intake-batch-table tr[data-row-key] td:nth-child(3)").first();
        await expect(room).toHaveText("-");
        await page.getByRole("button", { name: "筛选房间", exact: true }).click();
        await expect(page.getByRole("checkbox", { name: /空白/ }).first()).toBeVisible();
        await page.keyboard.press("Escape");
      }
      if (view === "billing-quantity-saved") {
        const month = page.locator(".quantity-saved-table tr[data-row-key] td:nth-child(2) .table-cell-text").first();
        await expect(month).toHaveText(/^\d{4}-\d{2}$/);
        expect(await month.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        const room = page.locator(".quantity-saved-table tr[data-row-key] td:nth-child(3) .table-cell-text").first();
        await expect(room).toHaveText("珠江新城小鼠饲养间");
        expect(await room.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
        await expect(page.locator(".quantity-saved-table tr[data-row-key] td:nth-child(5)").first()).toHaveText(
          "演示人员",
        );
        await page.getByRole("button", { name: "筛选实验负责人", exact: true }).click();
        await expect(page.getByRole("checkbox", { name: /演示人员/ }).first()).toBeVisible();
        await page.keyboard.press("Escape");
      }
      if (
        view === "workflow-center" ||
        view === "billing-quantity-saved" ||
        view === "reception-list" ||
        view === "intake-batches"
      ) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await snap(view, label);
        await page.setViewportSize(viewport);
      }
      if (
        view === "billing-quantity-saved" ||
        view === "billing-settlement" ||
        view === "workflow-center" ||
        view === "intake-batches"
      ) {
        await page.setViewportSize({ width: 390, height: 844 });
        const fields = page.getByRole("article").first().locator("dt:visible");
        await expect(fields).toHaveText(
          view === "billing-quantity-saved"
            ? ["月份", "房间", "项目负责人", "实验负责人", "到期日", "登记人员", "更新时间", "状态"]
            : view === "intake-batches"
              ? ["日期", "房间", "采购单号", "项目负责人", "实验负责人", "品系", "数量", "购买单位", "状态"]
              : view === "billing-settlement"
                ? ["结算月份", "费用类型", "金额", "结算状态"]
                : ["费用类型", "结算月份", "结算金额", "办理进度", "归档", "结算单", "报销单"],
        );
        await snap(view, label);
        await page.setViewportSize(viewport);
        await headers.first().waitFor();
      }
    }
  });

  test("desktop coverage widths", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = desktopCoverageProbe(page, info, "widths");
    await page.goto("/app");
    await page.locator(menu).waitFor();
    await ready(page);
    for (const [view, label] of entries.slice(0, 5)) {
      if (view !== "dashboard") await navigate(page, view, label);
      for (const [width, height] of [
        [1280, 720],
        [1366, 768],
        [1920, 1080],
        [2560, 1440],
        [1093, 614],
      ]) {
        await page.setViewportSize({ width, height });
        await ready(page);
        await snap(view, label + (width === 1093 ? "（1366 屏 125% 等效 CSS 视口）" : ""));
      }
      await page.setViewportSize(desktop);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator('html[data-theme="dark"]').waitFor();
      await ready(page);
      await snap("dark-" + view, "深色" + label);
      await page.emulateMedia({ colorScheme: "light" });
      await page.locator('html[data-theme="light"]').waitFor();
    }
    await navigate(page, "billing-quantity-saved", "已保存数量统计表");
    await measureDesktopList(page, info);
  });
}
