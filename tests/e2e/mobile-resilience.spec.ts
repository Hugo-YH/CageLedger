import { writeFile } from "node:fs/promises";
import type { Locator, Page, Route } from "@playwright/test";
import { expect, openSavedQuantitySheets, openWorkflowCenter, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { coverageProbe, measureScroll } from "./mobileCoverageProbe";

const button = (target: Page | Locator, name: string) => target.getByRole("button", { name, exact: true });
const rows = (page: Page) => page.locator('[data-ui="mobile-record-list"] article');

async function watchRows(page: Page) {
  return page.evaluateHandle(() => {
    const panel = document.querySelector(".quantity-saved-panel")!;
    let blankTransitions = 0;
    let mutations = 0;
    const observer = new MutationObserver(() => {
      mutations++;
      const row = panel.querySelector("article");
      if (!panel.isConnected || !row?.getClientRects().length || panel.querySelector('[data-ui="page-skeleton"]'))
        blankTransitions++;
    });
    observer.observe(panel, { subtree: true, childList: true });
    return () => {
      observer.disconnect();
      return { blankTransitions, mutations };
    };
  });
}

async function backFrom(page: Page, overlay: Locator) {
  await expect(overlay).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.cageledgerMobileOverlay)).toBe(true);
  await page.goBack();
  await expect(overlay).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await expect.poll(() => page.evaluate(() => !!history.state?.cageledgerMobileOverlay)).toBe(false);
}

const capture = process.env.UI_MOBILE_CAPTURE === "1";
if (capture) test.describe.configure({ mode: "default" });

test.beforeEach(async ({ page }) => {
  if (capture) {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
});

test("mobile resilience boot recovers from a failed session lookup", async ({ page }, info) => {
  const requests: Route[] = [];
  await page.route("**/api/auth/me?**", async (route) => {
    requests.push(route);
    if (requests.length > 1) await route.continue();
  });
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  await expect.poll(() => requests.length).toBe(1);
  const skeleton = page.locator('main[aria-busy="true"] .adm-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveCSS("animation-name", "none");
  if (capture) await page.screenshot({ path: info.outputPath("boot-loading-390.png") });
  await requests[0].fulfill({ status: 503, json: { error: "服务暂不可用" } });
  const alert = page.getByRole("alert");
  await expect(alert.locator(".adm-error-block")).toContainText("无法连接 CageLedger 服务");
  await expect(page.getByLabel("用户名", { exact: true })).toHaveCount(0);
  const reload = button(alert, "重新加载");
  await expect(reload).toBeInViewport();
  if (capture) await page.screenshot({ path: info.outputPath("boot-retry-390.png") });
  await reload.click();
  await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

if (process.env.UI_MOBILE_CAPTURE === "1") {
  test("mobile resilience retains records on timeouts and retries without duplicate reads", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = coverageProbe(page, info, "resilience");
    const held: Route[] = [];
    const offsets: number[] = [];
    let recover = false;
    await page.route("**/api/quantity-sheets?*", async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("view") !== "summary") return route.continue();
      const offset = Number(params.get("offset"));
      offsets.push(offset);
      if (!held.length || (!recover && offset === 10)) {
        held.push(route);
        return;
      }
      await route.continue();
    });
    await page.goto("/app");
    await openSavedQuantitySheets(page);
    await expect.poll(() => held.length).toBe(1);
    const skeleton = page.getByRole("status", { name: "已保存数量统计表正在加载", exact: true });
    await expect(skeleton.locator(".adm-skeleton").first()).toBeVisible();
    await snap("first-load", "首次读取延迟");
    await held[0].continue();
    const first = rows(page).first();
    await expect(rows(page)).toHaveCount(10);
    const code = await first.getByText(/^Z\d+$/).innerText();
    const list = page.locator('[data-ui="mobile-record-list"]');
    const watcher = await watchRows(page);
    const scroll = await measureScroll(list);
    expect(scroll.distance).toBeGreaterThan(390);
    expect(offsets).toEqual([0]);
    await first.locator(".mobile-select-record").click();
    await expect(page.getByText("已选 1 项", { exact: true })).toBeVisible();
    await button(page, "下一页").click();
    await expect.poll(() => held.length).toBe(2);
    const status = list.getByRole("status").filter({ hasText: "正在更新，暂显示上次结果" });
    await expect(status).toBeVisible();
    await expect(skeleton).toHaveCount(0);
    await expect(first).toContainText(code);
    await expect(button(first, "预览")).toBeDisabled();
    await expect(first.locator("input[type=checkbox]")).toBeChecked();
    await expect(first.locator("input[type=checkbox]")).toBeDisabled();
    await status.scrollIntoViewIfNeeded();
    await snap("refresh", "翻页等待时保留列表");
    const timeout = { status: 408, json: { error: "模拟读取超时" } };
    await held[1].fulfill(timeout);
    await expect.poll(() => held.length).toBe(3);
    await expect(first).toContainText(code);
    await held[2].fulfill(timeout);
    const alert = page.getByRole("alert").filter({ hasText: "列表更新失败" });
    await expect(alert).toContainText("模拟读取超时");
    await expect(button(first, "预览")).toBeDisabled();
    await expect(first.locator("input[type=checkbox]")).toBeChecked();
    await alert.scrollIntoViewIfNeeded();
    await snap("timeout", "一次自动重试后保留结果并暂停操作");
    recover = true;
    await button(alert, "重试").click();
    await expect(button(page, "第 2 页，共 3 页")).toBeVisible();
    await expect(first).not.toContainText(code);
    await expect(button(first, "预览")).toBeEnabled();
    await expect(alert).toHaveCount(0);
    await expect(page.getByText("已选 1 项", { exact: true })).toBeVisible();
    expect(offsets).toEqual([0, 10, 10, 10]);
    const changes = await watcher.evaluate((stop) => stop());
    await watcher.dispose();
    await writeFile(info.outputPath("quantity-scroll.json"), JSON.stringify({ scroll, changes, offsets }, null, 2));
    expect(changes.mutations).toBeGreaterThan(0);
    expect(changes.blankTransitions).toBe(0);
    await snap("recovered", "手动重试恢复到第二页");
    await button(page, "上一页").click();
    await expect(first).toContainText(code);
    await expect(first.locator("input[type=checkbox]")).toBeChecked();
  });

  test("mobile resilience backs out without applying filters and fits enlarged text", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = coverageProbe(page, info, "resilience");
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/app");
    await openSavedQuantitySheets(page);
    const filter = button(page, "筛选IACUC");
    await expect(rows(page)).toHaveCount(10);
    await filter.focus();
    await filter.click();
    const dialog = page.getByRole("dialog", { name: "筛选IACUC", exact: true });
    const code = "Z2099125";
    await dialog.getByPlaceholder("搜索IACUC").fill(code);
    await dialog.locator(".adm-check-list").getByText(code, { exact: true }).click();
    await expect(button(dialog, "应用（1）")).toBeEnabled();
    await backFrom(page, dialog);
    await expect(filter).toBeFocused();
    await expect(filter).not.toContainText("1");
    await expect(rows(page)).toHaveCount(10);
    await filter.click();
    await expect(dialog.getByPlaceholder("搜索IACUC")).toHaveValue("");
    await expect(button(dialog, "应用")).toBeEnabled();
    await dialog.getByPlaceholder("搜索IACUC").fill(code);
    await dialog.locator(".adm-check-list").getByText(code, { exact: true }).click();
    await button(dialog, "应用（1）").click();
    await expect(rows(page)).toHaveCount(1);
    const row = rows(page).first();
    await expect(row).toContainText("长名称演示课题组及联合研究中心项目负责人");
    // The quantity card now shows all nine fields without a disclosure.
    const visibleFields = ["月份", "房间", "项目负责人", "实验负责人", "到期日", "登记人员", "更新时间", "状态"];
    await expect(row.getByRole("term")).toHaveText(visibleFields);
    await expect(row.locator("dd:visible")).toHaveCount(visibleFields.length);
    await expect(row.getByRole("button", { name: /详情/ })).toHaveCount(0);
    // A scoped 150% text-only stress test, independent of browser zoom and device scale.
    const font = () =>
      row
        .locator("dl")
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const normal = await font();
    await page.addStyleTag({
      content: ".mobile-record dl,.mobile-record-actions .adm-button {font-size:" + normal * 1.5 + "px!important}",
    });
    expect(await font()).toBeCloseTo(normal * 1.5);
    await row.scrollIntoViewIfNeeded();
    await expect(button(row, "编辑")).toBeEnabled();
    await snap("text-150", "320 宽，长负责人名称和 150% 列表正文");
    await expect(button(page, "本页操作")).toHaveCount(0);
    await row.locator(".mobile-select-record").click();
    await expect(page.getByText("已选 1 项", { exact: true })).toBeVisible();
    await button(page, "本页操作").click();
    await backFrom(page, page.getByRole("menu"));
    await page.getByRole("tab", { name: "更多", exact: true }).click();
    await backFrom(page, page.getByRole("dialog", { name: "全部功能" }));
    await expect(row).toContainText(code);
    await expect(row.getByRole("term")).toHaveText(visibleFields);
    await expect(row.locator("dd:visible")).toHaveCount(visibleFields.length);
    await expect(row.getByRole("checkbox", { name: "选择 " + code })).toBeChecked();

    // Verify disclosure state across the same overlay/back cycle on a record
    // with secondary fields, including a real collapse after navigation.
    await page.getByRole("tab", { name: "更多", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "全部功能" });
    await button(menu, "帮助与反馈").click();
    await expect(menu).toBeHidden();
    const feedback = rows(page).filter({ hasText: "建议优化饲养间选择" });
    await feedback.getByRole("button", { name: /详情/ }).press("Enter");
    const collapse = feedback.getByRole("button", { name: /收起/ });
    await expect(collapse).toBeVisible();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("tab", { name: "更多", exact: true }).click();
    await backFrom(page, menu);
    await expect(collapse).toBeVisible();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await collapse.press("Enter");
    await expect(feedback.getByRole("button", { name: /详情/ })).toHaveAttribute("aria-expanded", "false");
  });

  test("mobile resilience drops a pending lock dialog on revocation and requires a new login", async ({
    page,
    request,
  }, info) => {
    const credentials = await prepareCoverage(page, "lock");
    const { snap } = coverageProbe(page, info, "resilience");
    const current = await page.request.get("/api/auth/me");
    const { user } = await current.json();
    expect(user).toMatchObject({ role: "room_admin", billingLockAllowed: true });
    await expect(await request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).toBeOK();
    await page.goto("/app");
    await openWorkflowCenter(page);
    const row = rows(page).filter({ hasText: "演示课题组1" });
    await button(row, "锁定").click();
    const confirm = page.getByRole("dialog", { name: "锁定该结算流程？" });
    await expect(confirm).toBeVisible();
    const changed = await request.put("/api/users/" + user.id, {
      data: { billingLockAllowed: false, expectedUpdatedAt: user.updatedAt },
    });
    await expect(changed).toBeOK();
    const revalidating = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/me");
    // Simulate another tab's invalidation notice. The server checks the real cookie.
    await page.evaluate(() => {
      const channel = new BroadcastChannel("cageledger:session");
      channel.postMessage("account");
      channel.close();
    });
    expect((await revalidating).status()).toBe(401);
    const account = page.getByLabel("用户名", { exact: true });
    await expect(account).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByText("演示课题组1", { exact: true })).toHaveCount(0);
    expect((await page.request.get("/api/billing-workflows")).status()).toBe(401);
    await snap("expired", "账号撤权后会话失效");
    await account.fill(credentials.username);
    await page.getByLabel("密码", { exact: true }).fill(credentials.password);
    await button(page, "登录").click();
    await expect(account).toHaveCount(0);
    await openWorkflowCenter(page);
    await expect(button(row, "登记")).toBeEnabled();
    await expect(button(row, "锁定")).toHaveCount(0);
    await expect(row.locator("input[type=checkbox]")).toHaveCount(0);
    const exportResult = await page.request.post("/api/billing-monthly-summary/export", { data: { month: "2026-11" } });
    expect(exportResult.status()).toBe(403);
    await snap("downgraded", "重新登录后移除锁定权限");
  });
}
