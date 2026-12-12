import { expect, openSettlementNavigation, test } from "./fixtures";

if (process.env.UI_DESKTOP_CAPTURE === "1") {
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
