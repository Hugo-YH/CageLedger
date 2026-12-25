import type { Page } from "@playwright/test";
import { APP_VERSION } from "../../src/react/version";
import type { SystemEnvironment, SystemUpdateStatus } from "../../src/contracts/administration";
import { openAuthenticatedAuditPage } from "./auditSession";

import { expect, openSettingsView, test } from "./fixtures";

async function login(page: Page, username = "admin", password = "admin123") {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
}

for (const [scenario, label, path, heading] of [
  ["system documentation actions load the local docs and release history", "项目文档", "/docs/", "CageLedger"],
  [
    "system release history opens from settings and returns to the same session",
    "更新记录",
    "/docs/releases/",
    "更新日志",
  ],
] as const) {
  test(scenario, async ({ page }, testInfo) => {
    await openAuthenticatedAuditPage(page, { realAnnouncements: true, initialView: "system" });
    await page.getByRole("group", { name: "系统信息操作", exact: true }).getByRole("button", { name: /更多/ }).click();
    for (const title of ["项目文档", "更新记录"]) {
      await expect(
        page.getByRole("menuitem", { name: title, exact: true }).locator(".ant-dropdown-menu-item-icon svg"),
      ).toBeVisible();
    }
    const destination = new URL(path, testInfo.project.use.baseURL).href;
    await Promise.all([
      page.waitForURL(destination, { waitUntil: "load" }),
      page.getByRole("menuitem", { name: label, exact: true }).click(),
    ]);
    await expect(page).toHaveURL(destination);
    await expect(page.getByRole("heading", { name: new RegExp(`^${heading}`), level: 1 })).toBeVisible();
    await expect(page.locator("#VPContent")).not.toBeEmpty();
    await testInfo.attach(label, { body: await page.screenshot(), contentType: "image/png" });
    await Promise.all([
      page.waitForURL(new URL("/app", testInfo.project.use.baseURL).href, { waitUntil: "load" }),
      page.getByRole("link", { name: "进入系统", exact: true }).click(),
    ]);
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
  });
}

test("administrator can inspect and refresh process metrics", async ({ page }, info) => {
  await page.setViewportSize({ width: 1218, height: 644 });
  await login(page);
  await openSettingsView(page, "关于系统");

  await expect(page.getByRole("heading", { name: "系统状态", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole("group", { name: "系统信息操作", exact: true })).toContainText("系统状态");
  await expect(page.locator(".system-pulse-tile").getByText("缓存命中率", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "数据缓存", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "HTTP 请求", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "SQLite", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "PDF 生成", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "请求分布", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "最近 24 小时性能记录", exact: true, level: 3 })).toBeVisible();
  await expect(page.getByRole("table", { name: "HTTP 请求分布" })).toBeVisible();
  await expect(page.getByRole("table", { name: "HTTP 请求分布" }).getByRole("columnheader")).toHaveText([
    "类别与资源",
    "请求总数",
    "慢请求",
    "应用 P95",
    "端到端 P95",
    "响应体积",
    "错误",
  ]);
  await expect(page.getByText("PDF 队列", { exact: true })).toBeVisible();
  await expect(page.getByLabel("PDF 缓存容量占用")).toBeVisible();
  const processHelp = page.getByRole("button", { name: "当前服务进程说明", exact: true });
  await processHelp.click();
  await expect(page.getByText(/自本次启动以来累计/)).toBeVisible();
  await processHelp.press("Escape");
  await expect(processHelp).toHaveAttribute("aria-expanded", "false");

  const diagnosticLayout = await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>(".system-diagnostics-grid");
    const titles = Array.from(document.querySelectorAll<HTMLElement>(".system-diagnostic-card h3"));
    return {
      columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0,
      titles: titles.map((title) => ({
        fontSize: getComputedStyle(title).fontSize,
        lineHeight: Number.parseFloat(getComputedStyle(title).lineHeight),
        height: title.getBoundingClientRect().height,
      })),
    };
  });
  expect(diagnosticLayout.columns).toBe(2);
  expect(diagnosticLayout.titles).toHaveLength(4);
  expect(diagnosticLayout.titles.every((title) => title.fontSize === "16px")).toBe(true);
  expect(diagnosticLayout.titles.every((title) => title.height <= title.lineHeight + 1)).toBe(true);

  const refreshed = page.waitForResponse(
    (response) => response.url().includes("/api/system/environment") && response.status() === 200,
  );
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await refreshed;
  await expect(page.getByRole("button", { name: "刷新状态", exact: true })).toBeEnabled();

  let updateFailed = true;
  let updateReads = 0;
  await page.route("**/api/system/update-check", (route) => {
    updateReads += 1;
    return updateFailed
      ? route.fulfill({ status: 503, json: { error: "测试更新服务暂不可用" } })
      : route.fulfill({
          json: {
            currentVersion: APP_VERSION,
            latestVersion: APP_VERSION,
            updateAvailable: false,
            latestUrl: `https://git.cellnucle.us/hugo/cageledger/releases/tag/v${APP_VERSION}`,
          } satisfies SystemUpdateStatus,
        });
  });
  expect(updateReads).toBe(0);
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  const updateError = page.getByRole("alert").filter({ hasText: "检查更新失败" });
  await expect(updateError).toContainText("测试更新服务暂不可用");
  await expect(updateError).not.toContainText("当前已是最新版本");
  expect(updateReads).toBe(1);
  await page.screenshot({ path: info.outputPath("system-update-error.png"), animations: "disabled" });
  updateFailed = false;
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "当前已是最新版本" })).toContainText(
    `最新发布版 ${APP_VERSION}`,
  );
  expect(updateReads).toBe(2);

  for (const viewport of [
    { width: 1180, height: 760 },
    { width: 760, height: 760 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.getByRole("heading", { name: "最近 24 小时性能记录", exact: true, level: 3 })).toBeVisible();
    await expect(page.getByRole("table", { name: "HTTP 请求分布" })).toBeVisible();
    const historyLayout = await page.locator(".system-history-summary").evaluate((element) => ({
      columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
      overflow: element.scrollWidth > element.clientWidth,
    }));
    expect(historyLayout.columns).toBe(viewport.width <= 480 ? 1 : 2);
    expect(historyLayout.overflow).toBe(false);
  }
});

test("stage diagnostics rank slow work, page on both layouts and hide unknown keys", async ({ page }) => {
  const added = {
    "iacuc_index.page": "伦理 · 检索结果分页",
    "intake_list.quarantine": "预约列表 · 关联检疫批次",
    "intake_upload.read": "预约图片 · 读取暂存原图",
    "intake_upload.verify": "预约图片 · 核对原图摘要",
    "husbandry.page": "饲养 · 报表分页",
    "reception_read.registration_detail": "接收管理 · 登记详情",
    "reception_read.selected": "接收管理 · 所选批次",
    "reception_read.preview": "接收管理 · 导出预览",
  };
  const keys = [
    "cache.wait",
    "quantity_read.locks",
    "occupancy.snapshot",
    "iacuc_index.expiry",
    "intake_upload.validate",
    "intake_recognition.model",
    "intake_filter.cards",
    "reception_read.page",
    "intake_list.projects",
    "husbandry.check",
    "husbandry.report",
    ...Object.keys(added),
    "document.send",
    "infrastructure.staff",
    "untrusted-user-value",
  ];
  await page.route("**/api/system/environment", async (route) => {
    const response = await route.fetch();
    const environment = (await response.json()) as SystemEnvironment;
    environment.performance.stages = Object.fromEntries(
      keys.map((key, index) => [
        key,
        { sampleCount: 1, operations: 1, rows: 0, bytes: 0, p50Ms: index, p95Ms: index, maxMs: index },
      ]),
    );
    await route.fulfill({ response, json: environment });
  });
  await login(page);
  await openSettingsView(page, "关于系统");
  const table = page.locator(".mobile-stages-table");
  await expect(table.locator("tbody > tr").first()).toContainText("设施 · 人员回填");
  await expect(table.locator("tbody > tr").nth(1)).toContainText("下载 · 发送正文");
  for (const label of Object.values(added)) await expect(table).toContainText(label);
  await expect(table).not.toContainText("untrusted-user-value");
  await expect(table).not.toContainText("缓存构建等待");
  const next = page.locator(".mobile-stages-table + .ant-pagination .ant-pagination-next button");
  await next.click();
  await expect(table).toContainText("预约统计 · 匹配项目");
  await next.click();
  await expect(table).toContainText("缓存构建等待");
  await page.setViewportSize({ width: 390, height: 844 });
  const back = page.locator(".mobile-stages-table + .mobile-pager").getByRole("button", { name: "上一页" });
  await back.click();
  await expect(table).toContainText("预约统计 · 匹配项目");
  await back.click();
  await expect(table).toContainText("设施 · 人员回填");
  for (const label of Object.values(added)) await expect(table).toContainText(label);
  await expect(table).not.toContainText("untrusted-user-value");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  keys.length = 0;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(table).toContainText("暂无处理阶段样本");
  await expect(page.locator(".mobile-stages-table + .ant-pagination")).toHaveCount(0);
});

test("room administrator does not request or see process metrics", async ({ page }) => {
  await login(page);
  const username = `e2e_status_room_${Date.now()}`;
  const createResponse = await page.request.post("/api/users", {
    data: {
      username,
      displayName: "E2E 状态房管",
      password: "e2e-password",
      role: "room_admin",
      roomIds: [],
    },
  });
  expect(createResponse.ok()).toBeTruthy();
  const created = (await createResponse.json()) as { user: { id: string } };

  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  let performanceRequests = 0;
  page.on("request", (request) => {
    if (
      request.url().includes("/api/system/environment") ||
      request.url().includes("/api/system/performance-history")
    ) {
      performanceRequests += 1;
    }
  });
  await login(page, username, "e2e-password");
  await openSettingsView(page, "关于系统");

  await expect(page.getByRole("heading", { name: "系统状态", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByText("运行指标由管理员维护", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "当前服务进程", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "刷新状态", exact: true })).toHaveCount(0);
  expect(performanceRequests).toBe(0);

  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await login(page);
  expect((await page.request.delete(`/api/users/${created.user.id}`)).ok()).toBeTruthy();
});
