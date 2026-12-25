import type { Page } from "@playwright/test";
import { openAuthenticatedAuditPage } from "./auditSession";

import {
  chooseCageRoom,
  expect,
  mockReleaseAnnouncements,
  openAdminWorkspaceWithRooms,
  openSettlementNavigation,
  openIntakeEntry,
  openQuantityEntry,
  openSettingsView,
  openWorkflowCenter,
  test,
} from "./fixtures";

const workspaceTitle = "实验动物笼位管理与计费系统";

async function openAuthenticatedWorkspace(page: Page, options?: { realAnnouncements: boolean }) {
  await openAuthenticatedAuditPage(page, options);
  await expect(page.getByRole("heading", { name: workspaceTitle, exact: true })).toBeVisible();
}

test("the sign-in card remains reachable on a short viewport", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/app");

  const username = page.getByLabel("用户名", { exact: true });
  const signIn = page.getByRole("button", { name: "登录", exact: true });
  await expect(username).toBeFocused();
  await signIn.click();
  await expect(page.getByText("请输入用户名", { exact: true })).toBeVisible();
  await expect(page.getByText("请输入密码", { exact: true })).toBeVisible();
  await expect(signIn).toBeInViewport({ ratio: 1 });
  const footer = page.locator(".login-version");
  await footer.scrollIntoViewIfNeeded();
  await expect(footer).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("landscape-login.png"), animations: "disabled" });
});

test("sign in within the warm workspace budget", async ({ page }, info) => {
  // Load the workspace modules before measuring login in the Vite development server.
  await openAuthenticatedWorkspace(page);
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  const sessionReads: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/me" || pathname === "/api/dashboard/overview") sessionReads.push(pathname);
  });
  if (!process.env.CI) {
    await page.evaluate((title) => {
      document.addEventListener(
        "submit",
        () => {
          performance.mark("login-submit");
          const observer = new MutationObserver(() => {
            const heading = Array.from(document.querySelectorAll("main h1, main h2")).find(
              (element) => element.textContent?.trim() === title && element.getClientRects().length > 0,
            );
            if (!heading) return;
            performance.measure("login-to-workspace", "login-submit");
            observer.disconnect();
          });
          observer.observe(document.body, { childList: true, subtree: true });
        },
        { capture: true, once: true },
      );
    }, workspaceTitle);
  }
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page.getByRole("heading", { name: workspaceTitle, exact: true })).toBeVisible();
  await expect(page.getByLabel("运营总览正在加载")).toHaveCount(0);
  expect(sessionReads).toEqual(["/api/dashboard/overview"]);
  if (!process.env.CI) {
    const duration = await page.evaluate(() => performance.getEntriesByName("login-to-workspace")[0]?.duration);
    await info.attach("warm-login", {
      body: JSON.stringify({ duration, sessionReads }),
      contentType: "application/json",
    });
    expect(duration).toBeLessThan(1_500);
  }
});

test("login and logout refresh the other tab from the server without echoing to the sender", async ({ page }) => {
  const peer = await page.context().newPage();
  try {
    await mockReleaseAnnouncements(peer);
    await Promise.all([page.goto("/app"), peer.goto("/app")]);
    for (const tab of [page, peer]) await expect(tab.getByRole("button", { name: "登录", exact: true })).toBeVisible();
    const checks: string[] = [];
    for (const tab of [page, peer]) {
      tab.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/auth/me") checks.push(tab === page ? "sender" : "peer");
      });
    }
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const logout = page.getByRole("button", { name: "退出登录", exact: true });
    await expect(logout).toBeVisible();
    await peer.bringToFront();
    await expect(peer.getByRole("heading", { name: workspaceTitle, exact: true })).toBeVisible();
    expect(checks).toEqual(["peer"]);

    await logout.click();
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
    await peer.bringToFront();
    await expect(peer.getByRole("button", { name: "登录", exact: true })).toBeVisible();
    await expect(peer.getByRole("heading", { name: workspaceTitle, exact: true })).toHaveCount(0);
    await expect.poll(() => checks).toEqual(["peer", "peer"]);
  } finally {
    await peer.close();
  }
});

test("open intake, cages, and quantity entry", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAdminWorkspaceWithRooms(page);
  await expect(page.getByRole("heading", { name: workspaceTitle, exact: true })).toBeVisible();
  await openIntakeEntry(page);
  await expect(page.getByRole("heading", { name: "接收笼卡", exact: true, level: 2 })).toBeVisible();
  await page
    .getByLabel("预约消息", { exact: true })
    .fill(
      "锐竞采购单号：C2026043035083 饲养需求批次号：（Z2025050）2026042903 供应商：广东南模生物科技有限公司 品系：c57 数量：70 饲养房间：8014 进驻日期：5月13日",
    );
  await page.getByRole("button", { name: "本地识别", exact: true }).click();
  await expect(page.getByLabel("饲养需求批次编号", { exact: true })).toHaveValue("（Z2025050）2026042903");
  await expect(page.getByLabel("数量（只）", { exact: true })).toHaveValue("70");
  await expect(
    page.locator("#intake-room").locator("xpath=ancestor::div[contains(@class, 'ant-select')][1]"),
  ).toContainText("8014");
  await page.getByRole("menuitem", { name: /二维码扫描/ }).click();
  await page
    .getByRole("dialog", { name: "离开并放弃未保存的修改？", exact: true })
    .getByRole("button", { name: "放弃修改并离开", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "识别笼卡", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "启动摄像头", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回笼卡管理", exact: true }).click();
  await expect(page.getByRole("heading", { name: "接收笼卡", exact: true, level: 2 })).toBeVisible();
  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await expect(page.getByRole("heading", { name: "笼位管理", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByText("请选择饲养间查看笼架", { exact: true })).toBeVisible();
  await chooseCageRoom(page, "8014");
  await expect(
    page.locator("#cages-room-select").locator("xpath=ancestor::div[contains(@class, 'ant-select')][1]"),
  ).toContainText("8014");
  await expect(page.getByRole("combobox", { name: "笼架", exact: true })).toHaveCount(0);
  await page
    .getByRole("region", { name: "房间笼架布局", exact: true })
    .getByRole("button", { name: /^8014 01 号笼架/ })
    .click();
  await page.getByRole("button", { name: /8014-01-A1/ }).click();
  await expect(page.getByRole("heading", { name: /编辑笼位 8014-01-A1/ })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "多选录入", exact: true }).click();
  await page.getByRole("button", { name: /8014-01-A1/ }).click();
  await expect(page.getByRole("button", { name: "批量编辑", exact: true })).toBeVisible();
  await openQuantityEntry(page);
  await expect(page.getByRole("heading", { name: "录入数量统计表", exact: true, level: 2 })).toBeVisible();
  await page.getByRole("combobox", { name: "房间号", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").getByText("8014", { exact: true }).click();
  await expect(
    page.locator("#quantity-sheet-room").locator("xpath=ancestor::div[contains(@class, 'ant-select')][1]"),
  ).toContainText("8014");
  await page.getByRole("switch", { name: "动物数量", exact: true }).setChecked(true);
  await page.getByLabel("第 1 行增加", { exact: true }).fill("10");
  await page.getByRole("combobox", { name: "第 1 行增加类型", exact: true }).click();
  await page.getByRole("option", { name: "购入", exact: true }).click();
  await expect(page.getByLabel("第 1 行结余总数", { exact: true })).toHaveAttribute("placeholder", "10");
});

test("open settlement and settings, then return home and sign out", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAuthenticatedWorkspace(page, { realAnnouncements: true });
  await openWorkflowCenter(page);
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true, level: 2 })).toBeVisible();
  const billingMenu = await openSettlementNavigation(page);
  const useMobile = await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches);
  if (useMobile) {
    await billingMenu.getByText("汇总导出", { exact: true }).click();
  } else {
    await billingMenu.locator('[data-ui="nav-billing-monthly-summary"]').click();
  }
  await expect(page.getByRole("heading", { name: "汇总导出", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByLabel("结算月份", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "导出月度汇总 Excel", exact: true })).toBeVisible();
  await openSettingsView(page, "房间管理");
  await expect(page.getByRole("heading", { name: "饲养间与笼架", exact: true, level: 2 })).toBeVisible();
  await openSettingsView(page, "工作人员管理");
  await expect(page.getByRole("heading", { name: "工作人员管理", exact: true, level: 2 })).toBeVisible();
  await openSettingsView(page, "IACUC 项目信息");
  await expect(page.getByRole("heading", { name: "IACUC 项目信息", exact: true, level: 2 })).toBeVisible();
  await openSettingsView(page, "操作日志");
  await expect(page.getByRole("heading", { name: "操作日志", exact: true, level: 2 })).toBeVisible();
  await openSettingsView(page, "关于系统");
  await expect(page.getByRole("heading", { name: "系统状态", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "当前服务进程", exact: true, level: 3 })).toBeVisible();
  const certificateDownload = page.getByRole("link", { name: "下载客户端证书", exact: true });
  await expect(certificateDownload).toHaveAttribute("href", "/docs/cageledger.crt");
  await expect(certificateDownload).toHaveAttribute("download", "cageledger.crt");
  const certificateResponse = await page.request.get("/docs/cageledger.crt");
  expect(certificateResponse.ok()).toBe(true);
  expect(await certificateResponse.text()).toContain("-----BEGIN CERTIFICATE-----");
  await expect(page.getByRole("link", { name: "查看安装说明", exact: true })).toHaveAttribute(
    "href",
    "/docs/operations/https-and-certificate",
  );
  await page.getByRole("button", { name: "隐藏导航栏", exact: true }).click();
  await expect(page.locator(".ant-shell")).toHaveClass(/ant-shell-collapsed/);
  await expect(page.getByRole("button", { name: "展开导航栏", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "展开导航栏", exact: true }).click();
  await Promise.all([
    page.waitForURL("/", { waitUntil: "load" }),
    page.getByRole("menuitem", { name: /主页/ }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await Promise.all([
    page.waitForURL("/app", { waitUntil: "load" }),
    page
      .getByRole("link", { name: /进入系统/ })
      .first()
      .click(),
  ]);
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
});
