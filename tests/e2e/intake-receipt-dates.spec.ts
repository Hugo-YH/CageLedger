import { seedTestInfrastructure, expect, openNavigationEntry, test } from "./fixtures";

test("bulk receipt reviews per-batch dates, preserves drafts on failure and exposes actual dates in reception", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  const health = await (await page.request.get("/api/health")).json();
  expect(health.database).toContain("cageledger-e2e-");
  const prefix = `receive-dates-${Date.now()}`;
  const supplier = `日期验证供应商-${prefix}`;
  const ids = [`${prefix}-dated`, `${prefix}-undated`];
  const versions: Record<string, string> = {};
  async function filterOwnBatches() {
    await page.getByRole("button", { name: "筛选购买单位", exact: true }).click();
    const filter = page.getByRole("group", { name: "筛选购买单位选项", exact: true });
    await filter.getByLabel("搜索购买单位筛选选项", { exact: true }).fill(supplier);
    const option = filter.getByRole("checkbox", { name: supplier, exact: false });
    await option.click();
    await expect(option).toBeChecked();
    await filter.getByRole("button", { name: "完成", exact: true }).click();
  }

  for (const [index, id] of ids.entries()) {
    const save = await page.request.post("/api/intake-batches", {
      data: {
        item: {
          id,
          batchNo: id,
          iacuc: "Z2026001",
          supplier,
          intakePurpose: "direct_sampling",
          pi: "项目负责人",
          owner: "实验负责人",
          intakeDate: index === 0 ? "2026-10-30" : "",
          status: "pending_receipt",
          quantity: 3,
          species: "mouse",
          finalCardCount: 0,
          receipts: [],
        },
      },
    });
    expect(save.ok(), await save.text()).toBe(true);
    versions[id] = (await save.json()).item.updatedAt;
  }
  try {
    const stale = await page.request.post("/api/intake-batches/confirm-receipt", {
      data: {
        ids,
        actualReceiptDates: Object.fromEntries(ids.map((id) => [id, "2026-11-01"])),
        expectedVersions: { ...versions, [ids[1]]: "stale" },
      },
    });
    expect(stale.status()).toBe(409);
    for (const id of ids) {
      const batch = (await (await page.request.get(`/api/intake-batches/${id}`)).json()).item;
      expect(batch.status).toBe("pending_receipt");
      expect(batch.receipts).toEqual([]);
    }
    await page.goto("/app");
    await openNavigationEntry(page, "笼卡管理", "待接收批次");
    await filterOwnBatches();
    for (const id of ids) await page.getByRole("checkbox", { name: `选择 ${id}`, exact: true }).check();
    await page.getByRole("button", { name: "标记已接收", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "确认实际接收日期", exact: true });
    await expect(dialog.getByLabel(`${ids[0]} 实际接收日期`, { exact: true })).toHaveValue("2026-10-30");
    await expect(dialog.getByLabel(`${ids[1]} 实际接收日期`, { exact: true })).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "确认已接收", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    for (const id of ids) await expect(page.getByRole("checkbox", { name: `选择 ${id}`, exact: true })).toBeChecked();
    await page.getByRole("button", { name: "标记已接收", exact: true }).click();
    for (const [index, id] of ids.entries()) {
      const input = dialog.getByLabel(`${id} 实际接收日期`, { exact: true });
      await input.fill(index === 0 ? "2026-11-01" : "2026-11-02");
      await input.press("Enter");
    }
    await page.screenshot({ path: testInfo.outputPath("receipt-date-confirmation.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const dateLabel = `${ids[0]} 实际接收日期`;
    const dateTrigger = dialog.getByRole("button", { name: dateLabel, exact: true });
    await expect(dateTrigger).toHaveText("2026-11-01");
    await dateTrigger.click();
    const calendar = page.getByRole("dialog", { name: dateLabel, exact: true });
    const anotherDate = calendar.getByRole("button", { name: "2026-11-03", exact: true });
    await anotherDate.press("Enter");
    await page.keyboard.press("Escape");
    await expect(calendar).toBeHidden();
    await expect(dateTrigger).toHaveText("2026-11-01");
    await expect(dateTrigger).toBeFocused();
    await expect(dialog.getByRole("button", { name: "确认已接收", exact: true })).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await dialog.getByLabel(`${ids[0]} 实际接收日期`, { exact: true }).boundingBox();
        return bounds ? bounds.x + bounds.width : Number.POSITIVE_INFINITY;
      })
      .toBeLessThanOrEqual(390);
    await page.screenshot({
      path: testInfo.outputPath("receipt-date-confirmation-mobile.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    let attempt = 0;
    await page.route("**/api/intake-batches/confirm-receipt", async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await route.fulfill({ status: 409, json: { error: "所选批次已更新" } });
      } else if (attempt === 2) {
        await route.fulfill({ status: 503, json: { error: "测试接收连接中断" } });
      } else await route.continue();
    });
    await dialog.getByRole("button", { name: "确认已接收", exact: true }).click();
    await expect(dialog.getByText("所选批次已更新，请返回列表重新勾选后确认接收。", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "确认已接收", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "返回列表重新选择", exact: true }).click();
    for (const id of ids) {
      await expect(page.getByRole("checkbox", { name: `选择 ${id}`, exact: true })).not.toBeChecked();
      await page.getByRole("checkbox", { name: `选择 ${id}`, exact: true }).check();
    }
    await page.getByRole("button", { name: "标记已接收", exact: true }).click();
    for (const [index, id] of ids.entries()) {
      const input = dialog.getByLabel(`${id} 实际接收日期`, { exact: true });
      await input.fill(index === 0 ? "2026-11-01" : "2026-11-02");
      await input.press("Enter");
    }
    await dialog.getByRole("button", { name: "确认已接收", exact: true }).click();
    await expect(dialog.getByText("测试接收连接中断", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel(`${ids[1]} 实际接收日期`, { exact: true })).toHaveValue("2026-11-02");
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/api/intake-batches/confirm-receipt") && r.status() === 201,
    );
    await dialog.getByRole("button", { name: "确认已接收", exact: true }).click();
    const result = await (await response).json();
    expect(result.receipts).toHaveLength(2);
    expect(result.tasks).toEqual([]);
    await expect(dialog).toBeHidden();
    const pendingRegion = page.getByRole("region", { name: "待接收批次列表" });
    for (const id of ids) await expect(pendingRegion.locator("tr", { hasText: id })).toHaveCount(0);
    await expect(page.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    const pendingActions = page.getByRole("group", { name: "待接收批次批量操作", exact: true });
    await expect(pendingActions.getByText("共 0 条", { exact: true })).toBeVisible();
    await pendingRegion.getByRole("button", { name: "筛选批次编号", exact: true }).click();
    const batchNumbers = page.getByRole("group", { name: "筛选批次编号选项", exact: true });
    await expect(batchNumbers.getByText("当前列没有可选项。", { exact: true })).toBeVisible();
    await batchNumbers.getByRole("button", { name: "完成", exact: true }).click();
    await openNavigationEntry(page, "接收管理", "接收列表");
    await filterOwnBatches();
    const region = page.getByRole("region", { name: "接收批次列表" });
    for (const [index, id] of ids.entries()) {
      const row = region.locator("tr", { hasText: id });
      await expect(row).toContainText(index === 0 ? "2026-11-01" : "2026-11-02");
      await expect(row).not.toContainText("原记录，待确认");
      const batch = (await (await page.request.get(`/api/intake-batches/${id}`)).json()).item;
      expect(batch.intakeDate).toBe(index === 0 ? "2026-10-30" : "");
      expect(batch.receipts).toHaveLength(1);
    }
  } finally {
    for (const id of ids) await page.request.delete(`/api/intake-batches/${id}`);
  }
});

test("a mistaken reception and print mark can both be undone from their lists", async ({ page }) => {
  test.setTimeout(60_000);
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await seedTestInfrastructure(page.request);
  await page.goto("/app");
  const id = `undo-status-${Date.now()}`;
  const saved = await page.request.post("/api/intake-batches", {
    data: {
      item: {
        id,
        batchNo: id,
        iacuc: "Z2026001",
        supplier: "撤回状态测试",
        pi: "项目负责人",
        owner: "实验负责人",
        intakeDate: "2026-12-01",
        roomName: "8014",
        status: "pending_print",
        quantity: 3,
        species: "mouse",
        finalCardCount: 1,
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const original = (await saved.json()).item;
  try {
    await openNavigationEntry(page, "笼卡管理", "待接收批次");
    const pending = page.getByRole("region", { name: "待接收批次列表" });
    const pendingRow = pending.getByRole("row").filter({ hasText: id });
    await pendingRow.getByRole("checkbox", { name: `选择 ${id}` }).check();
    await page.getByRole("button", { name: "标记已打印", exact: true }).click();
    await expect(page.getByRole("button", { name: "撤回打印", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "标记已接收", exact: true }).click();
    await page.getByRole("dialog", { name: "确认实际接收日期" }).getByRole("button", { name: "确认已接收" }).click();
    await expect(pendingRow).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const pageActions = page.getByRole("button", { name: "本页操作", exact: true });
    await openNavigationEntry(page, "接收管理", "接收列表");
    const reception = page.getByRole("region", { name: "接收批次列表" });
    const receivedRow = reception.getByRole("article").filter({ hasText: id });
    await expect(receivedRow.getByText("2026-12-01", { exact: true })).toBeVisible();
    await receivedRow.locator(".mobile-select-record").click();
    await expect(receivedRow.getByRole("checkbox", { name: `选择 ${id}` })).toBeChecked();
    await expect(page.getByRole("button", { name: "导出Excel", exact: true })).toBeEnabled();
    await pageActions.click();
    await page.getByRole("menuitem", { name: "撤回接收", exact: true }).click();
    await page.getByRole("dialog", { name: "撤回接收" }).getByRole("button", { name: "确认撤回" }).click();
    await expect(receivedRow).toHaveCount(0);

    await openNavigationEntry(page, "笼卡管理", "待接收批次");
    const pendingCard = pending.getByRole("article").filter({ hasText: id });
    const selectCard = pendingCard.getByRole("checkbox", { name: `选择 ${id}` });
    await pendingCard.locator(".mobile-select-record").click();
    await expect(selectCard).toBeChecked();
    const savedStatus = async () => (await (await page.request.get(`/api/intake-batches/${id}`)).json()).item.status;
    expect(await savedStatus()).toBe("printed");
    await pageActions.click();
    await page.getByRole("menuitem", { name: "撤回打印", exact: true }).click();
    const printReversal = page.getByRole("dialog", { name: "撤回打印" });
    await printReversal.getByRole("button", { name: "取消", exact: true }).click();
    await expect(selectCard).toBeChecked();
    expect(await savedStatus()).toBe("printed");
    await pageActions.click();
    await page.getByRole("menuitem", { name: "撤回打印", exact: true }).click();
    await printReversal.getByRole("button", { name: "确认撤回" }).click();
    await expect(selectCard).not.toBeChecked();

    const restored = (await (await page.request.get(`/api/intake-batches/${id}`)).json()).item;
    expect(restored.status).toBe("pending_print");
    expect(restored.intakeDate).toBe(original.intakeDate);
    expect(restored.receipts ?? []).toEqual(original.receipts ?? []);
    expect(restored.cards).toHaveLength(1);
    expect(restored.cards).toEqual(original.cards);
  } finally {
    await page.request.delete(`/api/intake-batches/${id}`);
  }
});
