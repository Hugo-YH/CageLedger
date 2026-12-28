import type { IntakeBatch } from "../../src/contracts/intake";
import { seedTestInfrastructure, expect, openNavigationEntry, test } from "./fixtures";

test("one reservation receives 37, 50 and 13 animals using distinct QR issues", async ({ page }, info) => {
  test.setTimeout(100000);
  expect((await (await page.request.get("/api/health")).json()).database).toContain("cageledger-e2e-");
  expect((await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } })).ok()).toBe(
    true,
  );
  await seedTestInfrastructure(page.request);
  const id = "split-delivery-" + Date.now();
  const url = "/api/intake-batches";
  const response = await page.request.post(url, {
    data: {
      item: {
        id,
        batchNo: id,
        iacuc: "Z2026001",
        supplier: "测试供应商",
        owner: "实验员",
        pi: "测试项目",
        roomName: "8014",
        quantity: 100,
        suggestedAnimalsPerCage: 5,
        finalCardCount: 20,
        suggestedCardCount: 20,
        species: "mouse",
        intakeDate: "2026-12-15",
        status: "pending_print",
        cards: [],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await page.goto("/app");
  await openNavigationEntry(page, "笼卡管理", "待接收批次");
  const row = page.locator("tr", { hasText: id }).first();
  const select = page.getByRole("checkbox", { name: "选择 " + id, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const codes = new Set<string>();
  const dialog = page.getByRole("dialog", { name: "确认实际接收日期" });
  for (const [remaining, count, actual] of [
    [100, 20, 37],
    [63, 13, 50],
    [13, 3, 13],
  ]) {
    if (remaining < 100) {
      await expect(row).toContainText("剩余 " + remaining + " 只");
      await expect(row).toContainText("本轮 " + count + " 张");
    }
    await select.check();
    await button("打印笼卡").click();
    await expect(page.getByText(new RegExp("距离整页 15 张还差 " + (15 - (count % 15)) + " 张"))).toBeVisible();
    const [popup, data, marked] = await Promise.all([
      page.waitForEvent("popup"),
      page.waitForResponse((r) => r.url().endsWith("/print-data")),
      page.waitForResponse((r) => r.url().endsWith("/mark-printed")),
      button("直接打印").click(),
    ]);
    expect(marked.ok(), await marked.text()).toBe(true);
    const printed: IntakeBatch = (await data.json()).items[0];
    expect(printed.quantity).toBe(remaining);
    expect(printed.cards).toHaveLength(count);
    for (const card of printed.cards) {
      expect(codes.has(card.qrId)).toBe(false);
      codes.add(card.qrId);
    }
    await expect(popup.locator(".temporary-card .temporary-qr-cell svg")).toHaveCount(count);
    await expect(popup.locator(".temporary-card").first()).toContainText("5/" + remaining);
    await popup.close();
    await button("标记已接收").click();
    const amount = dialog.getByLabel(id + " 本次实收只数", { exact: true });
    await expect(amount).toHaveValue(String(remaining));
    if (remaining === 100) {
      await amount.fill("101");
      await expect(button("确认已接收")).toBeDisabled();
    }
    await amount.fill(String(actual));
    await expect(dialog.getByLabel(/实际用卡张数/)).toHaveCount(0);
    if (remaining === 100) {
      for (const [width, height] of [
        [1440, 900],
        [1180, 820],
        [760, 834],
        [844, 390],
        [390, 844],
        [1280, 800],
      ]) {
        await page.setViewportSize({ width, height });
        await expect(amount).toHaveValue("37");
        await amount.focus();
        await expect(dialog.getByText(/还剩 63 只.*13 张新码笼卡/)).toBeVisible();
        const metrics = await dialog.locator(".intake-receipt-row").evaluate((element) => {
          const css = getComputedStyle(element);
          return {
            display: css.display,
            columns: css.gridTemplateColumns,
            gap: css.gap,
            minWidth: css.minWidth,
            overflow: Math.max(
              element.scrollWidth - element.clientWidth,
              document.documentElement.scrollWidth - innerWidth,
            ),
          };
        });
        expect(metrics.display).toBe("grid");
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        await info.attach("receipt-" + width, { body: JSON.stringify(metrics), contentType: "application/json" });
        await page.screenshot({ path: info.outputPath("receipt-" + width + ".png"), animations: "disabled" });
      }
    }
    const [received] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/confirm-receipt")),
      button("确认已接收").click(),
    ]);
    expect(received.ok(), await received.text()).toBe(true);
    const batch: IntakeBatch = (await received.json()).batches[0];
    expect(batch.remainingQuantity).toBe(remaining - actual);
    expect(batch.receipts.at(-1)).toMatchObject({ actualQuantity: actual });
    expect(batch.receipts.at(-1)).not.toHaveProperty("usedCardCount");
    expect(batch.finalCardCount).toBe(20);
    await expect(dialog).toBeHidden();
    if (remaining <= 63) {
      // Hover pauses the success notices over the history buttons in both lists.
      await page.mouse.move(0, 0);
      await expect(button("关闭通知")).toHaveCount(0);
    }
    if (remaining === 63) {
      await row.getByRole("button", { name: "接收记录" }).click();
      await expect(page.getByText(/实收 37 只/)).toBeVisible();
      await expect(page.getByText(/实收 50 只/)).toBeVisible();
      await page.keyboard.press("Escape");
    }
  }
  await expect(row).toHaveCount(0);
  const final: IntakeBatch = (await (await page.request.get(url + "/" + id)).json()).item;
  expect(final).toMatchObject({ quantity: 100, status: "received", finalCardCount: 20, receivedQuantity: 100 });
  expect(final.receipts.map((entry) => entry.actualQuantity)).toEqual([37, 50, 13]);
  expect(codes.size).toBe(36);
  await openNavigationEntry(page, "接收管理", "接收列表");
  await button(`查看 ${id} 的分次接收记录`).click();
  await expect(page.getByText(/第 3 次 · 2026-12-15 · 13 只/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("received-history.png"), animations: "disabled" });
});
