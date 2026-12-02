import type { AssistantAnswer } from "../../src/contracts/assistant";
import { expect, test } from "./fixtures";

test("reads highlighted answers in light and dark themes with local scrolling on a phone", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  await expect(login).toBeOK();
  const reply: AssistantAnswer = {
    answer: [
      "### 10 月 30 日的在养数量",
      "刘胜组在数量统计表中已登记 **24 只小鼠**。",
      [
        "| 饲养间 | 期初 | 转入 | 转出 | 登记结余 |",
        "| --- | ---: | ---: | ---: | ---: |",
        "| 8014 | 16 | 2 | 0 | 18 |",
        "| 8015 | 8 | 0 | 2 | 6 |",
      ].join("\n"),
      "> 数据来源为两间饲养间当日已保存的数量统计表。",
    ].join("\n\n"),
    results: [],
    textFormat: "markdown",
  };
  await page.route("**/api/assistant/ask", (route) => route.fulfill({ json: reply }));
  await page.goto("/app");
  await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
  const dialog = page.getByRole("dialog", { name: "CageLedger 助手" });
  const input = dialog.getByRole("textbox", { name: "业务查询问题" });
  await input.fill("刘胜组 10 月 30 日养了多少只小鼠？");
  await input.press("Enter");
  const emphasis = dialog.getByText("24 只小鼠", { exact: true });
  const table = dialog.getByRole("region", { name: "回答表格" });
  await expect(dialog.getByRole("heading", { name: "10 月 30 日的在养数量" })).toBeInViewport();
  await expect(emphasis).toBeInViewport();
  await expect(table.getByRole("cell", { name: "8014" })).toBeVisible();
  await expect.poll(() => table.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const colors = new Set<string>();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const styles = await emphasis.evaluate((el) => {
      const body = el.closest(".ant-drawer-body")!;
      return {
        tag: el.tagName,
        emphasis: getComputedStyle(el).color,
        bodyText: getComputedStyle(el.parentElement!).color,
        fits: body.scrollWidth <= body.clientWidth + 1,
      };
    });
    expect(styles.tag).toBe("STRONG");
    expect(styles.emphasis).not.toBe(styles.bodyText);
    expect(styles.fits).toBe(true);
    colors.add(styles.emphasis);
    await dialog.screenshot({
      path: testInfo.outputPath(`assistant-markdown-${colorScheme}.png`),
      animations: "disabled",
    });
  }
  expect(colors.size).toBe(2);
  await page.setViewportSize({ width: 320, height: 740 });
  await table.focus();
  await table.press("ArrowRight");
  await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const field = await input.boundingBox();
  const send = await dialog.getByRole("button", { name: "查询", exact: true }).boundingBox();
  expect(field!.x + field!.width).toBeLessThanOrEqual(send!.x);
  expect(field!.y + field!.height).toBeGreaterThan(send!.y);
  expect(send!.height).toBeGreaterThanOrEqual(44);
});
