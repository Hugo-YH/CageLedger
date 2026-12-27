import { expect, openNavigationEntry, openQuantityEntry, test } from "./fixtures";
import { openAuthenticatedAuditPage } from "./auditSession";
import { compatibilityCase } from "./compatibilityCases";

test(
  "the startup screen is visible while the application script is waiting",
  compatibilityCase("startup-motion"),
  async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entryHeld = false;
    await page.route(/\/(?:src\/main\.tsx|assets\/index-[\w-]+\.js)$/, async (route) => {
      entryHeld = true;
      await gate;
      await route.continue();
    });
    // Returning from goto at commit makes Playwright snapshot scroll positions
    // while CSS is still loading in Firefox. Start observing on the blank page
    // and keep navigation pending until the real entry script is released.
    const stylesReady = page.waitForFunction(
      () =>
        document.readyState !== "loading" &&
        document.getElementById("root") !== null &&
        Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).every(
          (link) => link.sheet !== null,
        ),
    );
    const loaded = page.goto("/app");
    try {
      await Promise.race([stylesReady, loaded]);
      await expect.poll(() => entryHeld).toBe(true);
      const startup = page.locator("#root > main[aria-busy='true']");
      await expect(startup.getByText("CageLedger", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "登录", exact: true })).toHaveCount(0);
    } finally {
      release();
      await loaded;
    }
    await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
  },
);

test("mobile month selection confirms the same year-month value used on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAuthenticatedAuditPage(page);
  await openNavigationEntry(page, "技术服务费管理", "录入技术服务明细");
  const trigger = page.getByRole("button", { name: "月份", exact: true });
  await expect(trigger).toHaveText(/^\d{4}-\d{2}$/);
  const [year, month] = (await trigger.innerText()).split("-");
  const earlier = Number(month) > 1;
  const selectedMonth = Number(month) + (earlier ? -1 : 1);
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "月份", exact: true });
  await picker
    .getByRole("button", { name: `选择${earlier ? "上" : "下"}一项：${selectedMonth} 月`, exact: true })
    .press("Enter");
  await expect(picker.getByRole("button", { name: `当前选择的是：${selectedMonth} 月`, exact: true })).toBeAttached();
  await picker.getByRole("button", { name: "确定", exact: true }).press("Enter");
  const selected = `${year}-${String(selectedMonth).padStart(2, "0")}`;
  await expect(trigger).toHaveText(selected);
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 1180, height: 900 });
  await expect(page.getByRole("textbox", { name: "月份", exact: true })).toHaveValue(selected);
});

test("native dashboard skeletons become still without replacing content or issuing another read", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/api/dashboard/overview*", async (route) => {
    reads += 1;
    await gate;
    await route.fallback();
  });
  try {
    await openAuthenticatedAuditPage(page);
    const region = page.locator('.ant-dashboard-view[data-ui="page-skeleton"]');
    await expect(region).toBeVisible();
    const original = await region.elementHandle();
    const animationNames = () =>
      region
        .locator(".ant-skeleton")
        .evaluateAll((roots) =>
          roots
            .flatMap((root) => [root, ...root.querySelectorAll("*")])
            .map((node) => getComputedStyle(node).animationName),
        );
    await expect.poll(async () => (await animationNames()).some((name) => name !== "none")).toBe(true);
    const requested = reads;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(async () => (await animationNames()).every((name) => name === "none")).toBe(true);
    expect(reads).toBe(requested);
    expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
    await page.screenshot({ path: info.outputPath("dashboard-loading-reduced.png"), animations: "disabled" });
  } finally {
    release();
  }
  await expect(page.locator('.ant-dashboard-view[data-ui="page-skeleton"]')).toHaveCount(0);
});

test("theme, motion and mobile breakpoint changes preserve drafts and usable control geometry", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openAuthenticatedAuditPage(page);
  await openQuantityEntry(page);
  const project = page.getByRole("textbox", { name: "项目名称", exact: true });
  await project.fill("切换主题和屏幕后保留的草稿");
  const desktopRoom = page
    .getByRole("combobox", { name: "房间号", exact: true })
    .locator("xpath=ancestor::*[contains(@class,'ant-select')][last()]");
  const save = page.getByRole("button", { name: "保存统计表", exact: true });
  const footer = page.locator(".workspace-footer");

  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: colorScheme === "dark" ? "reduce" : "no-preference" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    for (const width of [768, 767, 390, 1180]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(footer).toHaveCount(width < 768 ? 0 : 1);
      await expect(project).toHaveValue("切换主题和屏幕后保留的草稿");
      await expect(project).toHaveCSS("font-size", width < 768 ? "16px" : "14px");
      const room = width < 768 ? page.getByRole("button", { name: "房间号", exact: true }) : desktopRoom;
      await expect(room).toHaveCSS("height", width < 768 ? "44px" : "32px");
      await expect(save).toHaveCSS("height", width < 768 ? "44px" : "32px");
      await project.focus();
      await page.keyboard.press("End");
      await expect(project).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (width === 390) {
        await page.getByRole("tab", { name: "更多", exact: true }).click();
        const sheet = page.locator(".ant-mobile-navigation-sheet");
        await expect(sheet).toBeInViewport({ ratio: 1 });
        const buttons = await sheet.getByRole("button").evaluateAll((nodes) =>
          nodes.map((node) => {
            const { height, width } = node.getBoundingClientRect();
            return { height, width };
          }),
        );
        expect(buttons.length).toBeGreaterThan(0);
        for (const bounds of buttons) {
          expect(bounds.height).toBeGreaterThanOrEqual(44);
          expect(bounds.width).toBeGreaterThanOrEqual(44);
        }
        const evidence = await sheet.evaluate((element) => ({
          color: getComputedStyle(element).color,
          background: getComputedStyle(element).getPropertyValue("--adm-color-background").trim(),
          expectedBackground: getComputedStyle(document.documentElement).getPropertyValue("--surface").trim(),
        }));
        expect(evidence.background).toBe(evidence.expectedBackground);
        await testInfo.attach(`mobile-navigation-${colorScheme}-style`, {
          body: JSON.stringify(evidence),
          contentType: "application/json",
        });
        await page.screenshot({
          path: testInfo.outputPath(`mobile-navigation-${colorScheme}.png`),
          animations: "disabled",
        });
        await sheet.getByRole("button", { name: "关闭", exact: true }).click();
        await expect(sheet).toBeHidden();
      }
    }
  }
});
