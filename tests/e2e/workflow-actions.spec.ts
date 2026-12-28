import { compatibilityCase } from "./compatibilityCases";
import { openAuditWorkspace, openAuthenticatedAuditPage } from "./auditSession";
import type { Page, Route } from "@playwright/test";
import { expect, openWorkflowCenter, selectAntOptionByKeyboard, test } from "./fixtures";

async function mockPagedWorkflows(page: Page) {
  const workflows = Array.from({ length: 22 }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");
    return {
      id: `mock-page-${number}`,
      pi: `分页负责人 ${number}`,
      month: "2026-08",
      iacucs: [],
      totalAmount: 0,
      workflowStatus: "statement_sent",
      sourceType: index === 21 ? "pi_merged_technical_service" : "pi_merged_quantity_sheet",
    };
  });
  await page.route("**/api/billing-workflows?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const filters = JSON.parse(params.get("columnFilters") || "{}") as Record<string, string[]>;
    const filtered = workflows.filter(
      (item) =>
        (!filters.feeType?.length ||
          filters.feeType.includes(
            item.sourceType === "pi_merged_technical_service" ? "technical_service" : "feeding",
          )) &&
        (!filters.pi?.length || filters.pi.includes(item.pi)) &&
        (!filters.month?.length || filters.month.includes(item.month)),
    );
    if (params.get("sortKey") === "pi") {
      filtered.sort((left, right) => left.pi.localeCompare(right.pi) * (params.get("sortDir") === "desc" ? -1 : 1));
    }
    const limit = Number(params.get("limit"));
    const offset = Number(params.get("offset") || 0);
    return route.fulfill({
      json: { items: filtered.slice(offset, offset + limit), page: { total: filtered.length, limit, offset } },
    });
  });
  await page.route("**/api/filter-options?*", (route) => {
    const column = new URL(route.request().url()).searchParams.get("column");
    const items =
      column === "feeType"
        ? [
            { value: "feeding", label: "饲养费", count: 21 },
            { value: "technical_service", label: "技术服务费", count: 1 },
          ]
        : workflows.map((item) => ({ value: item.pi, label: item.pi, count: 1 }));
    return route.fulfill({ json: { items } });
  });
  return workflows;
}

async function authenticateLockOperator(page: Page) {
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  const username = `batch-lock-${Date.now()}-${test.info().retry}`;
  const created = await page.request.post("/api/users", {
    data: {
      username,
      displayName: "锁定授权人员",
      password: "batch-lock-e2e",
      role: "room_admin",
      roomIds: [],
      billingLockAllowed: true,
    },
  });
  expect(created.ok()).toBeTruthy();
  await page.request.post("/api/auth/logout");
  const login = await page.request.post("/api/auth/login", { data: { username, password: "batch-lock-e2e" } });
  expect(login.ok()).toBeTruthy();
  expect((await login.json()).user).toMatchObject({ role: "room_admin", billingLockAllowed: true });
}

async function loginLockOperator(page: Page) {
  await authenticateLockOperator(page);
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
}

for (const status of ["statement_sent", "statement_archived", "statement_locked"]) {
  test(`${status} lock action shows errors and allows a deliberate retry`, async ({ page }) => {
    await openAuthenticatedAuditPage(page);
    const action = status === "statement_locked" ? "解锁" : "锁定";
    const workflow = {
      id: "mock-lock",
      pi: "流程负责人",
      month: "2026-08",
      iacucs: [],
      totalAmount: 0,
      workflowStatus: status,
    };
    await page.route("**/api/billing-workflows?*", (route) =>
      route.fulfill({ json: { items: [workflow], page: { total: 1, limit: 20, offset: 0 } } }),
    );
    let writes = 0;
    let pending: Route | undefined;
    await page.route("**/api/billing-workflows/advance", (route) => {
      writes += 1;
      pending = route;
    });
    await openWorkflowCenter(page);
    const row = page.getByRole("row").filter({ hasText: "流程负责人" });
    const slots = row.locator(".workflow-row-action-slot");
    await expect(slots).toHaveText([
      status === "statement_sent" ? "登记" : "查看",
      status === "statement_locked" ? "" : "撤回",
      action,
    ]);
    await expect(slots.locator(".ant-btn-icon")).toHaveCount(0);
    const trigger = slots.nth(2).getByRole("button", { name: action, exact: true });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await expect(trigger).toHaveCSS("height", "32px");
      await expect(trigger).toHaveCSS("width", "64px");
      await test.info().attach(`${status}-${colorScheme}-actions`, {
        body: await row.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      });
      await test.info().attach(`${status}-${colorScheme}-style`, {
        body: JSON.stringify(
          await trigger.evaluate((element) => {
            const style = getComputedStyle(element);
            return { color: style.color, background: style.backgroundColor, border: style.borderColor };
          }),
        ),
        contentType: "application/json",
      });
    }
    await trigger.click();
    const popup = page.getByRole("tooltip").filter({ hasText: `${action}该结算流程？` });
    const confirm = popup.getByRole("button", { name: action, exact: true });
    await confirm.click();
    await expect.poll(() => writes).toBe(1);
    await expect(trigger).toHaveClass(/ant-btn-loading/);
    await expect(trigger).toBeDisabled();
    await pending?.fulfill({ status: 403, json: { error: `${action}请求被拒绝` } });
    await expect(page.getByRole("alert")).toContainText(`${action}请求被拒绝`);
    await expect(trigger).toBeEnabled();
    await expect(popup).toBeHidden();
    await trigger.click();
    await confirm.click();
    await expect.poll(() => writes).toBe(2);
    await pending?.fulfill({ json: { ok: true, item: workflow } });
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

test("revoke keeps the reason on failure and protects the pending retry until success", async ({ page }) => {
  await openAuthenticatedAuditPage(page);
  const workflow = {
    id: "mock-revoke",
    pi: "撤回负责人",
    month: "2026-08",
    iacucs: [],
    totalAmount: 0,
    workflowStatus: "statement_sent",
  };
  await page.route("**/api/billing-workflows?*", (route) =>
    route.fulfill({ json: { items: [workflow], page: { total: 1, limit: 20, offset: 0 } } }),
  );
  let writes = 0;
  let pending: Route | undefined;
  await page.route("**/api/billing-workflows/advance", (route) => {
    writes += 1;
    pending = route;
  });
  await page.setViewportSize({ width: 1287, height: 652 });
  await openWorkflowCenter(page);
  const row = page.getByRole("row").filter({ hasText: "撤回负责人" });
  const trigger = row.getByRole("button", { name: "撤回", exact: true });
  const actions = row.locator(".workflow-row-actions").getByRole("button");
  await expect(actions).toHaveText(["登记", "撤回", "锁定"]);
  for (const button of await actions.all()) {
    await expect(button).toHaveCSS("height", "32px");
    await expect(button).toHaveCSS("width", "64px");
  }
  await test.info().attach("workflow-actions", { body: await row.screenshot(), contentType: "image/png" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "撤回结算流程" });
  const submit = dialog.getByRole("button", { name: "确认撤回" });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("撤回原因").fill("核对材料后重新发起");
  await submit.click();
  await expect.poll(() => writes).toBe(1);
  await expect(submit).toHaveClass(/ant-btn-loading/);
  await pending?.fulfill({ status: 403, json: { error: "暂时无法撤回" } });
  await expect(dialog.getByRole("alert")).toContainText("暂时无法撤回");
  await expect(dialog.getByLabel("撤回原因")).toHaveValue("核对材料后重新发起");
  await submit.click();
  await expect.poll(() => writes).toBe(2);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /取\s*消/ })).toBeDisabled();
  await expect(dialog.getByLabel("撤回原因")).toBeDisabled();
  await expect(dialog.getByLabel("撤回原因")).toHaveValue("核对材料后重新发起");
  expect(writes).toBe(2);
  await pending?.fulfill({ json: { ok: true, item: workflow } });
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("撤回原因")).toHaveValue("");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("batch locking keeps selected workflows across pages, page sizes and sorting after selection is cleared", async ({
  page,
}) => {
  await loginLockOperator(page);
  const workflows = await mockPagedWorkflows(page);
  const writes: Array<{ workflowId: string; toStatus: string }> = [];
  let releaseFirst!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route("**/api/billing-workflows/advance", async (route) => {
    const payload = route.request().postDataJSON() as { workflowId: string; toStatus: string };
    writes.push(payload);
    if (writes.length === 1) await firstWrite;
    const workflow = workflows.find((item) => item.id === payload.workflowId);
    if (workflow) workflow.workflowStatus = payload.toStatus;
    await route.fulfill({ json: { ok: true, item: workflow } });
  });
  await openWorkflowCenter(page);
  const panel = page.getByRole("region", { name: "结算流程列表", exact: true });
  const toolbar = page.getByRole("group", { name: "结算流程批量操作", exact: true });
  await page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true }).check();
  await panel.locator(".ant-pagination-next").click();
  await page.getByRole("checkbox", { name: "选择 分页负责人 21 2026-08 结算流程", exact: true }).check();
  await expect(toolbar).toContainText("已选 2 项");
  await page.getByLabel("每页显示条数").click();
  await page.getByRole("option", { name: "5 条/页", exact: true }).click();
  await expect(toolbar).toContainText("已选 2 项");
  await expect(page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true })).toBeChecked();
  const sort = page.getByRole("button", { name: "项目负责人，点击切换排序", exact: true });
  await sort.click();
  await sort.click();
  await expect(page.getByRole("checkbox", { name: "选择 分页负责人 21 2026-08 结算流程", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true })).toHaveCount(0);
  await expect(toolbar).toContainText("已选 2 项");
  await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
  const confirmation = page.getByRole("tooltip").filter({ hasText: "批量锁定 2 条结算流程？" });
  await confirmation.getByRole("button", { name: "批量锁定", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  await toolbar.getByRole("button", { name: "清空选择", exact: true }).click();
  await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  await expect(toolbar).toContainText("正在处理");
  releaseFirst();
  await expect(page.getByRole("status").filter({ hasText: "已锁定 2 条结算流程。" })).toBeVisible();
  expect(writes.map((payload) => payload.workflowId)).toEqual(["mock-page-01", "mock-page-21"]);
  expect(writes.every((payload) => payload.toStatus === "statement_locked")).toBe(true);
});

test("applying a workflow filter clears the selection and discards an unconfirmed batch lock", async ({ page }) => {
  await loginLockOperator(page);
  const workflows = await mockPagedWorkflows(page);
  const writes: string[] = [];
  await page.route("**/api/billing-workflows/advance", (route) => {
    const payload = route.request().postDataJSON() as { workflowId: string };
    writes.push(payload.workflowId);
    return route.fulfill({ json: { ok: true, item: workflows.find((item) => item.id === payload.workflowId) } });
  });
  await openWorkflowCenter(page);
  const toolbar = page.getByRole("group", { name: "结算流程批量操作", exact: true });
  await page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true }).check();
  await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
  const confirmation = page.getByRole("tooltip").filter({ hasText: "批量锁定 1 条结算流程？" });
  await expect(confirmation).toBeVisible();
  await page.getByRole("button", { name: "筛选项目负责人", exact: true }).click();
  const filterPanel = page.locator(".table-filter-panel:visible");
  const option = filterPanel.getByRole("checkbox", { name: /分页负责人 22/ });
  // Ant synchronizes the controlled group value in an effect after the click.
  await expect(toolbar).toContainText("已选 1 项");
  await option.click();
  await expect(option).toBeChecked();
  await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  await expect(page.getByText("范围已变化，已清空选择", { exact: true })).toBeVisible();
  await expect(confirmation).toBeHidden();
  await expect(toolbar.getByRole("button", { name: "批量锁定", exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
  await expect(filterPanel).toBeVisible();
  await filterPanel.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 分页负责人 22 2026-08 结算流程", exact: true }).check();
  await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
  await confirmation.getByRole("button", { name: "批量锁定", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已锁定 1 条结算流程。" })).toBeVisible();
  expect(writes).toEqual(["mock-page-22"]);
});

test("fee type uses one desktop filter and clears selection without changing the default order", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAuthenticatedAuditPage(page);
  await mockPagedWorkflows(page);
  await openWorkflowCenter(page);
  const month = page.getByRole("columnheader").filter({ hasText: "结算月份" });
  const toolbar = page.getByRole("group", { name: "结算流程批量操作", exact: true });
  await expect(month).toHaveAttribute("aria-sort", "descending");
  await expect(month).not.toHaveClass(/app-table-user-sort/);
  await expect(page.getByRole("combobox", { name: "费用类型" })).toHaveCount(0);
  await expect(page.getByText("紧凑", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("已应用筛选")).toHaveCount(0);
  const feeFilter = page.getByRole("button", { name: "筛选费用类型", exact: true });
  const monthFilter = month.getByRole("button", { name: "筛选结算月份", exact: true });
  await expect(feeFilter).toHaveCSS("opacity", "0");
  await expect(monthFilter).toHaveCSS("opacity", "0");
  await page.screenshot({ path: info.outputPath("default.png"), animations: "disabled" });
  await month.hover();
  await expect(monthFilter).toHaveCSS("opacity", "1");
  await expect(feeFilter).toHaveCSS("opacity", "0");
  await page.screenshot({ path: info.outputPath("hover-month.png"), animations: "disabled" });
  await page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true }).check();
  await expect(toolbar).toContainText("已选 1 项");
  await page.getByRole("columnheader", { name: /费用类型/ }).hover();
  await expect(feeFilter).toHaveCSS("opacity", "1");
  await expect(monthFilter).toHaveCSS("opacity", "0");
  await feeFilter.click();
  const panel = page.getByRole("group", { name: "筛选费用类型选项", exact: true });
  const search = panel.getByRole("searchbox");
  const technicalService = panel.getByRole("checkbox", { name: /技术服务费\s*1$/ });
  const feeding = panel.getByRole("checkbox", { name: /饲养费\s*21$/ });
  await expect(feeding).toBeVisible();
  await technicalService.hover();
  await expect(feeFilter).toHaveCSS("opacity", "1");
  await page.screenshot({ path: info.outputPath("fee-filter.png"), animations: "disabled" });
  await search.fill("技术");
  await expect(feeding).toHaveCount(0);
  await technicalService.click();
  await expect(technicalService).toBeChecked();
  await expect(page.getByLabel("已应用筛选")).toContainText("费用类型：技术服务费");
  await expect(feeFilter).toHaveCSS("opacity", "1");
  await expect(page.getByRole("row").filter({ hasText: "分页负责人" })).toHaveCount(1);
  await expect(
    page.getByRole("checkbox", { name: "选择 分页负责人 22 2026-08 结算流程", exact: true }),
  ).not.toBeChecked();
  await expect(toolbar.getByText(/^已选/)).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "批量锁定" })).toHaveCount(0);
  await search.fill("");
  await panel.getByRole("checkbox", { name: "多选", exact: true }).check();
  await feeding.check();
  await expect(technicalService).toBeChecked();
  await expect(page.getByRole("row").filter({ hasText: "分页负责人" })).toHaveCount(20);
  await feeding.uncheck();
  await expect(page.getByRole("row").filter({ hasText: "分页负责人" })).toHaveCount(1);
  await panel.getByRole("button", { name: "完成", exact: true }).click();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "清除列筛选" }).click();
  await expect(feeFilter).toHaveCSS("opacity", "0");
  await expect(page.getByRole("row").filter({ hasText: "分页负责人" })).toHaveCount(20);
  await expect(page.getByLabel("已应用筛选")).toHaveCount(0);
  await page.getByRole("button", { name: "结算月份，点击切换排序" }).click();
  await expect(month).toHaveAttribute("aria-sort", "ascending");
  await expect(month).toHaveClass(/app-table-user-sort/);
  const sorted = month.getByRole("button", { name: "结算月份，点击切换排序" });
  expect(await sorted.evaluate((button) => button.scrollWidth - button.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("sorted.png"), animations: "disabled" });
});

test("fee type uses the mobile column filter to apply and clear a selection", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAuthenticatedAuditPage(page);
  await mockPagedWorkflows(page);
  await openWorkflowCenter(page);
  const feeFilter = page.getByRole("button", { name: "筛选费用类型", exact: true });
  const drawer = page.getByRole("dialog", { name: "筛选费用类型", exact: true });
  const cards = page.getByRole("article").filter({ hasText: "分页负责人" });
  await expect(feeFilter).toHaveCount(1);
  await feeFilter.click();
  await drawer.locator(".adm-check-list").getByText("技术服务费", { exact: true }).click();
  await page.screenshot({ path: info.outputPath("fee-filter-mobile.png"), animations: "disabled" });
  await drawer.getByRole("button", { name: "应用（1）", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("分页负责人 22");
  await feeFilter.click();
  await drawer.getByRole("button", { name: "清空", exact: true }).click();
  await drawer.getByRole("button", { name: "应用", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(cards.first()).toContainText("分页负责人 01");
});

test(
  "desktop list restores paging sorting density and filters across business navigation without selections",
  compatibilityCase("workflow-context"),
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockPagedWorkflows(page);
    await openAuthenticatedAuditPage(page, { initialView: "workflow-center" });
    const panel = page.getByRole("region", { name: "结算流程列表", exact: true });
    await panel.waitFor({ state: "visible" });
    await expect(panel.getByRole("checkbox", { name: /选择 分页负责人/ })).toHaveCount(20);
    await page.getByRole("button", { name: /^列设置/ }).press("Enter");
    const compact = page.getByRole("radio", { name: "紧凑", exact: true });
    await compact.press("Space");
    await expect(compact).toBeChecked();
    await compact.press("Escape");
    await page.getByRole("button", { name: "项目负责人，点击切换排序", exact: true }).press("Enter");
    // The pager is disabled while the sorted rows are loading. A key press
    // can reach the previous sort button and put row 21 on the first page.
    await panel.locator(".ant-pagination-next").click();
    await expect(panel.locator(".ant-pagination-item-active")).toHaveText("2");
    const selected = page.getByRole("checkbox", { name: "选择 分页负责人 21 2026-08 结算流程", exact: true });
    await selected.check();
    await expect(selected).toBeChecked();
    const overview = page.getByRole("menuitem", { name: /总览/ });
    await overview.press("Enter");
    await expect(panel).toBeHidden();
    await openWorkflowCenter(page);
    await expect(selected).toBeVisible();
    await expect(selected).not.toBeChecked();
    await expect(page.locator(".ant-table-small").first()).toBeVisible();
    await expect(panel.locator(".ant-table")).toHaveClass(/ant-table-small/);
    await expect(panel.locator(".ant-pagination-item-active")).toHaveText("2");
    await page.getByRole("button", { name: "筛选项目负责人", exact: true }).press("Enter");
    const filter = page.locator(".table-filter-panel:visible");
    const ownerFilter = filter.getByRole("checkbox", { name: /分页负责人 22/ });
    await ownerFilter.press("Space");
    await expect(ownerFilter).toBeChecked();
    await filter.getByRole("button", { name: "完成", exact: true }).press("Enter");
    await expect(page.getByLabel("已应用筛选")).toContainText("负责人：分页负责人 22");
    await overview.press("Enter");
    await expect(panel).toBeHidden();
    await openWorkflowCenter(page);
    await expect(page.getByLabel("已应用筛选")).toContainText("负责人：分页负责人 22");
    await expect(panel.locator(".ant-pagination-item-active")).toHaveText("1");
    await page.getByRole("button", { name: "清除列筛选", exact: true }).press("Enter");
    await expect(page.getByLabel("已应用筛选")).toHaveCount(0);
    await expect(panel.getByRole("checkbox", { name: /选择 分页负责人/ })).toHaveCount(20);
  },
);

test(
  "partial batch lock retains only failures and deliberate retry never repeats successful writes",
  compatibilityCase("workflow-partial-retry"),
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await authenticateLockOperator(page);
    const workflows = await mockPagedWorkflows(page);
    // Two selected workflows and a third that must never be submitted.
    workflows.splice(3);
    const writes: string[] = [];
    await page.route("**/api/billing-workflows/advance", (route) => {
      const payload = route.request().postDataJSON() as { workflowId: string };
      writes.push(payload.workflowId);
      if (payload.workflowId === "mock-page-02" && writes.length === 2)
        return route.fulfill({ status: 409, json: { error: "测试版本冲突，请核对" } });
      const workflow = workflows.find((item) => item.id === payload.workflowId);
      if (workflow) workflow.workflowStatus = "statement_locked";
      return route.fulfill({ json: { ok: true, item: workflow } });
    });
    await openAuditWorkspace(page, "workflow-center");
    const toolbar = page.getByRole("group", { name: "结算流程批量操作", exact: true });
    for (const number of ["01", "02"])
      await page.getByRole("checkbox", { name: `选择 分页负责人 ${number} 2026-08 结算流程`, exact: true }).check();
    await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
    let popup = page.getByRole("tooltip").filter({ hasText: "批量锁定 2 条结算流程？" });
    await popup.getByRole("button", { name: "取消", exact: true }).click();
    await expect(popup).toBeHidden();
    expect(writes).toEqual([]);
    await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
    await popup.getByRole("button", { name: "批量锁定", exact: true }).click();
    const partialNotice = page
      .locator(".ant-notification-notice-warning")
      .filter({ hasText: "结算流程批量锁定部分完成" });
    await expect(partialNotice).toHaveAttribute("role", "status");
    await expect(partialNotice).toContainText("1 条未完成");
    await expect(page.locator(".ledger-batch-notice")).toContainText("以下结算流程未完成");
    await expect(page.locator(".ant-popconfirm:visible")).toHaveCount(0);
    await expect(toolbar).toContainText("已选 1 项");
    await expect(
      page.getByRole("checkbox", { name: "选择 分页负责人 01 2026-08 结算流程", exact: true }),
    ).not.toBeChecked();
    await expect(
      page.getByRole("checkbox", { name: "选择 分页负责人 02 2026-08 结算流程", exact: true }),
    ).toBeChecked();
    await partialNotice.getByRole("button", { name: "关闭通知", exact: true }).click();
    await expect(page.locator(".ledger-batch-notice")).toBeVisible();
    expect(writes).toEqual(["mock-page-01", "mock-page-02"]);
    await toolbar.getByRole("button", { name: "批量锁定", exact: true }).click();
    popup = page.getByRole("tooltip").filter({ hasText: "批量锁定 1 条结算流程？" });
    // Firefox includes Ant's collapsed loading icon in the accessible name after a retry.
    const retryConfirm = popup.getByRole("button", { name: /批量锁定$/ });
    await expect(retryConfirm).not.toHaveClass(/ant-btn-loading/);
    await retryConfirm.click();
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    expect(writes).toEqual(["mock-page-01", "mock-page-02", "mock-page-02"]);
  },
);

test(
  "desktop page size and scroll restore and detail cancellation keeps context",
  compatibilityCase("workflow-scroll-context"),
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    const workflows = await mockPagedWorkflows(page);
    workflows[0].workflowStatus = "statement_locked";
    await page.route("**/api/billing-workflows/mock-page-01", (route) =>
      route.fulfill({ json: { workflow: workflows[0], events: [] } }),
    );
    await openAuthenticatedAuditPage(page, { initialView: "workflow-center" });
    const panel = page.getByRole("region", { name: "结算流程列表", exact: true });
    // Follow the shared Ant virtual-list keyboard contract; DOM option clicks
    // auto-scroll in Firefox and emit a native APZ diagnostic even on the release baseline.
    await selectAntOptionByKeyboard(page, page.getByLabel("每页显示条数"));
    const row = panel.getByRole("row").filter({ hasText: "分页负责人 01" });
    await row.getByRole("button", { name: "查看", exact: true }).click();
    const detail = page.getByRole("dialog", { name: /结算流程详情/ });
    await expect(detail.getByText("负责人", { exact: true })).toBeVisible();
    await expect(detail.getByText("¥0.00", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(row.getByRole("button", { name: "查看", exact: true })).toBeFocused();
    await page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>("[data-ui=workspace]");
      const target =
        workspace && /(auto|scroll)/.test(getComputedStyle(workspace).overflowY)
          ? workspace
          : document.scrollingElement!;
      target.scrollTop = 250;
    });
    const scroll = () =>
      page.evaluate(() => {
        const workspace = document.querySelector<HTMLElement>("[data-ui=workspace]");
        return workspace && /(auto|scroll)/.test(getComputedStyle(workspace).overflowY)
          ? workspace.scrollTop
          : document.scrollingElement!.scrollTop;
      });
    await expect.poll(scroll).toBeGreaterThan(150);
    const before = await scroll();
    await page.getByRole("menuitem", { name: /总览/ }).click();
    await openWorkflowCenter(page);
    await expect(panel.locator(".ant-table-tbody > tr[data-row-key]")).toHaveCount(22);
    await expect(panel.locator(".ant-pagination-options")).toContainText("50 条/页");
    await expect.poll(async () => Math.abs((await scroll()) - before)).toBeLessThan(5);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await expect(panel.locator(".ant-table-tbody > tr[data-row-key]")).toHaveCount(22);
    await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" });
    await expect(panel.locator(".ant-pagination-options")).toContainText("50 条/页");
  },
);

test(
  "shrinking data corrects an out-of-range remembered page",
  compatibilityCase("workflow-page-shrink"),
  async ({ page }) => {
    const workflows = await mockPagedWorkflows(page);
    // Restore the list directly so the initial dashboard resize cannot overlap a sidebar expansion.
    await openAuthenticatedAuditPage(page, { initialView: "workflow-center" });
    const panel = page.getByRole("region", { name: "结算流程列表", exact: true });
    await expect(panel).toBeVisible();
    await page.getByLabel("每页显示条数").click();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    // The old rows stay read-only until the new page arrives. The pager can move
    // as that placeholder is replaced, so wait for actual rows before clicking.
    const rows = panel.locator(".ant-table-tbody > tr[data-row-key]");
    const firstItem = (number: string) =>
      panel.getByRole("checkbox", { name: `选择 分页负责人 ${number} 2026-08 结算流程`, exact: true });
    await expect(panel.locator(".ant-pagination-options")).toContainText("10 条/页");
    await expect(rows).toHaveCount(10);
    await expect(firstItem("01")).toBeEnabled();
    await panel.locator(".ant-pagination-next").click();
    await expect(panel.locator(".ant-pagination-item-active")).toHaveText("2");
    await expect(firstItem("11")).toBeEnabled();
    workflows.splice(2);
    await panel.locator(".ant-pagination-next").click();
    await expect(panel.locator(".ant-pagination-item-active")).toHaveText("1");
    await expect(rows).toHaveCount(2);
    await expect(firstItem("01")).toBeEnabled();
  },
);

test("lock operators select only eligible statuses and changing month clears selection", async ({ page }) => {
  await loginLockOperator(page);
  const workflows = await mockPagedWorkflows(page);
  workflows[0].workflowStatus = "statement_generated";
  workflows[1].workflowStatus = "statement_archived";
  workflows[2].workflowStatus = "statement_locked";
  workflows[3].workflowStatus = "statement_signed_returned";
  workflows[4].workflowStatus = "submitted_to_finance";
  await page.route("**/api/filter-options?*", (route) =>
    route.fulfill({
      json: { items: ["2026-08", "2026-09"].map((month) => ({ value: month, label: month, count: workflows.length })) },
    }),
  );
  await openWorkflowCenter(page);
  for (const number of ["01", "03", "04", "05"])
    await expect(
      page.getByRole("checkbox", { name: `选择 分页负责人 ${number} 2026-08 结算流程`, exact: true }),
    ).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "选择 分页负责人 02 2026-08 结算流程", exact: true })).toBeEnabled();
  await page.getByRole("checkbox", { name: "全选当前页可锁定的结算流程" }).check();
  const toolbar = page.getByRole("group", { name: "结算流程批量操作", exact: true });
  await expect(toolbar).toContainText("已选 16 项");
  await expect(toolbar.getByRole("button", { name: "批量锁定", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "筛选结算月份", exact: true }).click();
  const filter = page.locator(".table-filter-panel:visible");
  await filter.getByRole("searchbox").fill("2026-09");
  const month = filter.getByRole("checkbox", { name: /^9月/ });
  await expect(month).toBeVisible();
  await expect(filter.locator(".ant-tree-treenode-motion")).toHaveCount(0);
  await month.click();
  await expect(month).toBeChecked();
  await filter.getByRole("button", { name: "完成", exact: true }).click();
  await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "批量锁定", exact: true })).toHaveCount(0);
});
