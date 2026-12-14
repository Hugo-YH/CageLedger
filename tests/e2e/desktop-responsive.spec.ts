import { expect, openSavedQuantitySheets, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";

// The feedback list is the live MobileRecordList consumer with pull-to-refresh.
// Exercise it in Chromium through native touch input rather than calling its handler.
if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("touch refresh retains feedback and quantity records survive the desktop breakpoint", async ({ page }, info) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepareCoverage(page, "admin");
    await page.goto("/app");
    await page.getByRole("tab", { name: "更多", exact: true }).tap();
    const menu = page.locator(".ant-mobile-navigation-sheet");
    await menu.getByRole("button", { name: "帮助与反馈", exact: true }).tap();
    await expect(menu).toBeHidden();

    const pull = page.locator(".adm-pull-to-refresh");
    const record = pull.getByRole("article").filter({ hasText: "建议优化饲养间选择" });
    await expect(record).toBeVisible();
    await expect(pull.locator('[data-ui="mobile-record-list"]')).toHaveAttribute("aria-busy", "false");
    await record.evaluate((node) => {
      for (let current: Element | null = node; current; current = current.parentElement) {
        if (current.scrollTop) current.scrollTo({ top: 0, behavior: "instant" });
      }
    });
    const { x, y } = await record.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + Math.min(75, rect.height / 2));
      if (!node.contains(document.elementFromPoint(x, y)) || y + 260 >= innerHeight)
        throw new Error("Feedback card is outside the touch surface");
      return { x, y };
    });
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let offset = 20; offset <= 260; offset += 20) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + offset }] });
      }
      await expect(pull.locator(".adm-pull-to-refresh-head-content")).toHaveText("释放立即刷新");
      const [response] = await Promise.all([
        page.waitForResponse(
          (res) => {
            const url = new URL(res.url());
            return (
              res.request().method() === "GET" &&
              url.pathname === "/api/feedback" &&
              url.searchParams.get("view") === "summary"
            );
          },
          { timeout: 10_000 },
        ),
        cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }),
      ]);
      expect(response.status()).toBe(200);
      expect((await response.json()).items).toContainEqual(expect.objectContaining({ title: "建议优化饲养间选择" }));
    } finally {
      await cdp.detach();
    }
    await expect(pull.locator('[data-ui="mobile-record-list"]')).toHaveAttribute("aria-busy", "false");
    await expect(record).toBeVisible();
    await record.getByRole("button", { name: /详情/ }).tap();
    const collapse = record.getByRole("button", { name: /收起/ });
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await collapse.tap();

    await openSavedQuantitySheets(page);
    const list = page.locator(".quantity-saved-list");
    const sizes = [
      [390, 844],
      [760, 900],
      [768, 1024],
      [844, 390],
      [390, 844],
    ];
    for (const [step, [width, height]] of sizes.entries()) {
      await page.setViewportSize({ width, height });
      const cards = list.getByRole("article");
      const rows = list.locator("tr.ant-table-row");
      await expect(width < 768 ? cards : rows).toHaveCount(10);
      await expect(width < 768 ? rows : cards).toHaveCount(0);
      await expect(list.getByText("Z2099125", { exact: true }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: info.outputPath(`quantity-${step}-${width}x${height}.png`) });
    }
  });
}
