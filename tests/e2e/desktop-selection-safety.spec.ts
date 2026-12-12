import { expect, openSettlementNavigation, test } from "./fixtures";

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test("rechecks earlier pages before a settlement write when a result leaves the filter", async ({ page }, info) => {
    expect((await (await page.request.get("/api/health")).json()).database).toContain("cageledger-e2e-");
    await expect(
      await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
    ).toBeOK();
    const candidates = Array.from({ length: 31 }, (_, i) => ({
      id: `cross-${i}`,
      pi: `跨页负责人${i + 1}`,
      month: "2026-09",
      feeType: "feeding",
      iacucs: ["T1000001"],
      manager: "演示",
      totalAmount: 130,
      hasWorkflow: false,
      workflowStatus: "statement_generated",
    }));
    const writes: string[] = [];
    let checks = 0;
    await page.route("**/api/billing-statements/**", (route) => {
      writes.push(route.request().method());
      return route.abort();
    });
    await page.route("**/api/settlement-candidates?*", (route) => {
      const query = new URL(route.request().url()).searchParams;
      const limit = Number(query.get("limit"));
      const offset = Number(query.get("offset"));
      if (limit === 100) checks += 1;
      const current = offset || checks ? candidates.slice(1) : candidates;
      return route.fulfill({
        json: {
          items: current.slice(offset, offset + limit),
          page: { total: current.length, limit, offset },
          filterOptions: {},
        },
      });
    });
    await page.goto("/app");
    await openSettlementNavigation(page);
    await page.getByRole("menuitem", { name: /结算列表/ }).click();
    await page.getByRole("button", { name: "选择本页", exact: true }).click();
    const toolbar = page.getByRole("group", { name: "结算批量操作", exact: true });
    await expect(toolbar).toContainText("已选 10 项");
    await page.locator(".ant-pagination-next").click();
    await expect(page.getByRole("checkbox", { name: "选择 跨页负责人12 2026-09 结算项", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "批量发起结算", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "批量发起结算流程", exact: true });
    await dialog.getByRole("button", { name: "发起 10 个流程", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/跨页勾选的结算范围或内容已变化/)).toBeVisible();
    await expect(toolbar).not.toContainText("已选 10 项");
    await expect(page.getByRole("button", { name: "发起结算流程", exact: true })).toBeDisabled();
    expect(checks).toBe(1);
    expect(writes).toEqual([]);
    await page.screenshot({ path: info.outputPath("flow-cross-page-settlement.png"), animations: "disabled" });
  });

  test("removes a selected settlement that has left a complete result on refresh", async ({ page }, info) => {
    expect((await (await page.request.get("/api/health")).json()).database).toContain("cageledger-e2e-");
    const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
    await expect(login).toBeOK();
    const item = {
      id: "scope-guard-1",
      pi: "选择验证",
      month: "2026-09",
      feeType: "feeding",
      iacucs: ["Z2099124"],
      manager: "演示",
      totalAmount: 98765432.16,
      hasWorkflow: false,
      workflowStatus: "statement_generated",
    };
    const writes: string[] = [];
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let changed = false;
    await page.route("**/api/billing-statements/**", (route) => {
      writes.push(route.request().method());
      return route.abort();
    });
    await page.route("**/api/settlement-candidates?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const second = query.get("sortKey") === "pi";
      if (second) {
        changed = true;
        await hold;
      }
      const items = second ? [] : [item];
      await route.fulfill({ json: { items, page: { total: items.length, limit: 10, offset: 0 }, filterOptions: {} } });
    });
    await page.goto("/app");
    await openSettlementNavigation(page);
    await page.getByRole("menuitem", { name: /结算列表/ }).click();
    const row = page.getByRole("checkbox", { name: "选择 选择验证 2026-09 结算项", exact: true });
    const start = page.getByRole("button", { name: "发起结算流程", exact: true });
    const amount = page.getByRole("cell", { name: "¥98,765,432.16", exact: true });
    await expect(amount).toBeVisible();
    expect(await amount.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await row.check();
    await expect(start).toBeEnabled();
    await page.getByRole("button", { name: "项目负责人姓名，点击切换排序", exact: true }).click();
    try {
      await expect.poll(() => changed).toBe(true);
      await expect(start).toBeDisabled();
      await expect(row).toBeDisabled();
    } finally {
      release();
    }
    await expect(row).toHaveCount(0);
    await expect(page.getByText("暂无匹配的结算项", { exact: true })).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(page.getByText(/已选 1 项/)).toHaveCount(0);
    await expect(page.getByText("已选全部可选结果", { exact: true })).toHaveCount(0);
    expect(writes).toEqual([]);
    await page.screenshot({ path: info.outputPath("flow-stale-settlement.png"), animations: "disabled" });
  });
}
