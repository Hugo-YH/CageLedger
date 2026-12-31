import { compatibilityCase } from "./compatibilityCases";
import {
  expect,
  openNavigationEntry,
  openQuantityEntry,
  openSavedQuantitySheets,
  seedTestInfrastructure,
  test,
} from "./fixtures";

for (const viewport of [
  { width: 1325, height: 644 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 844, height: 390 },
]) {
  test(`quantity entry actions remain usable while scrolling at ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await openQuantityEntry(page);
    const toolbar = page.locator(".quantity-entry-toolbar");
    await expect(toolbar).toBeVisible();
    // The toolbar now appears before its independently loaded form metadata.
    await expect(page.locator("#quantity-sheet-entry-form")).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "保存统计表", exact: true })).toBeEnabled();
    if (viewport.width < 768) {
      await expect(toolbar.getByRole("button", { name: "新建", exact: true })).toHaveCount(0);
      const pageActions = page.getByRole("button", { name: "本页操作", exact: true });
      await expect(pageActions).toHaveCount(1);
      await pageActions.click();
      await expect(page.getByRole("menuitem", { name: "新建", exact: true })).toBeVisible();
      await page.getByRole("menuitem", { name: "取消", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "新建", exact: true })).toBeHidden();
      await expect(pageActions).toBeFocused();
      await expect(pageActions).toHaveAttribute("aria-expanded", "false");
    }
    const scroll = async (top: number) =>
      toolbar.evaluate((element, offset) => {
        let owner = element.parentElement;
        while (
          owner &&
          !(/auto|scroll/.test(getComputedStyle(owner).overflowY) && owner.scrollHeight > owner.clientHeight)
        ) {
          owner = owner.parentElement;
        }
        const target = owner ?? document.scrollingElement!;
        target.scrollTo({ top: offset, behavior: "instant" });
        return target.scrollTop;
      }, top);

    expect(await scroll(500)).toBeGreaterThan(300);
    if (viewport.height > 500) {
      await expect(toolbar).toBeInViewport({ ratio: 1 });
      await expect(toolbar).toHaveCSS("position", "sticky");
      const top = (await toolbar.boundingBox())!.y;
      await scroll(700);
      await expect.poll(async () => (await toolbar.boundingBox())!.y).toBeCloseTo(top, 0);
    } else {
      // A short landscape viewport keeps the existing non-sticky policy to leave room for the form.
      await expect(toolbar).toHaveCSS("position", "relative");
      await scroll(0);
    }
    const save = toolbar.getByRole("button", { name: "保存统计表", exact: true });
    await save.click({ trial: true });
    const evidence = await toolbar.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        position: getComputedStyle(element).position,
        top: rect.top,
        height: rect.height,
        right: rect.right,
        viewport: innerWidth,
        controls: [...element.querySelectorAll("button")].map((button) => ({
          label: button.textContent,
          height: getComputedStyle(button).height,
          radius: getComputedStyle(button).borderRadius,
        })),
      };
    });
    expect(evidence.right).toBeLessThanOrEqual(viewport.width);
    await testInfo.attach("toolbar-computed-style", {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
    await page.screenshot({ path: testInfo.outputPath("quantity-toolbar.png") });
    await scroll(0);
    const entryBounds = (await toolbar.boundingBox())!;
    await openSavedQuantitySheets(page);
    const savedToolbar = page.getByRole("group", { name: "已保存统计表操作", exact: true });
    await expect(savedToolbar).toBeVisible();
    const savedBounds = (await savedToolbar.boundingBox())!;
    expect(savedBounds.x).toBeCloseTo(entryBounds.x, 0);
    expect(savedBounds.y).toBeCloseTo(entryBounds.y, 0);
    const title = savedToolbar.getByRole("heading", { name: "已保存数量统计表", exact: true });
    await expect(title).toHaveCSS("font-size", "24px");
    await expect(title).toHaveCSS("font-weight", "600");
    await expect(savedToolbar).toHaveCSS("position", "relative");
    await page.screenshot({ path: testInfo.outputPath("saved-quantity-toolbar.png") });
  });
}

test("quantity editor restores sticky layout after zoom and a short visual viewport, then cleans up on navigation", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 1000 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByLabel("用户名", { exact: true })).toBeHidden();
  const workspace = page.locator('[data-ui="workspace"]');
  await workspace.evaluate((owner: HTMLElement) => {
    owner.style.scrollPaddingTop = "17px";
    owner.style.setProperty("--cl-workspace-toolbar-offset", "21px");
  });
  await openQuantityEntry(page);
  const toolbar = page.locator(".quantity-entry-toolbar");
  await expect(toolbar).toHaveCSS("position", "sticky");
  const offsets = () =>
    workspace.evaluate((owner: HTMLElement) => {
      return {
        padding: `${Math.round(parseFloat(owner.style.scrollPaddingTop))}px`,
        offset: `${Math.round(parseFloat(owner.style.getPropertyValue("--cl-workspace-toolbar-offset")))}px`,
      };
    });
  const activeOffsets = await offsets();
  expect(parseFloat(activeOffsets.padding)).toBeGreaterThan(17);

  await page.evaluate(() => {
    document.body.style.zoom = "3";
  });
  await expect
    .poll(() =>
      toolbar.evaluate(
        (element) => element.getBoundingClientRect().height > (window.visualViewport?.height ?? innerHeight) * 0.25,
      ),
    )
    .toBe(true);
  await expect(toolbar).toHaveCSS("position", "relative");
  expect(await offsets()).toEqual({ padding: "17px", offset: "21px" });
  await page.evaluate(() => {
    document.body.style.zoom = "1";
  });
  await expect(toolbar).toHaveCSS("position", "sticky");
  expect(await offsets()).toEqual(activeOffsets);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2.5 });
  await expect.poll(() => page.evaluate(() => window.visualViewport!.height)).toBeLessThanOrEqual(500);
  await expect(toolbar).toHaveCSS("position", "relative");
  expect(await offsets()).toEqual({ padding: "17px", offset: "21px" });
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await expect(toolbar).toHaveCSS("position", "sticky");
  expect(await offsets()).toEqual(activeOffsets);
  await cdp.detach();

  for (const width of [1180, 760]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(toolbar).toHaveCSS("position", "sticky");
    // The breakpoint changes the bar's row count. Wait for the resize-driven
    // scroll reservation before asking the browser to reveal a form field.
    await expect
      .poll(() =>
        toolbar.evaluate((element) => {
          const owner = element.closest<HTMLElement>('[data-ui="workspace"]')!;
          const expected =
            element.getBoundingClientRect().height +
            Number.parseFloat(getComputedStyle(owner).paddingTop) +
            Number.parseFloat(getComputedStyle(element).top) +
            8;
          return Math.abs(Number.parseFloat(owner.style.scrollPaddingTop) - expected);
        }),
      )
      .toBeLessThan(1);
    const requiredField = page.getByLabel("IACUC 编号", { exact: true });
    await requiredField.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
    const anchorGeometry = await toolbar.evaluate((element) => {
      const owner = element.closest<HTMLElement>('[data-ui="workspace"]')!;
      return {
        bar: element.getBoundingClientRect().toJSON(),
        owner: owner.getBoundingClientRect().toJSON(),
        padding: getComputedStyle(owner).paddingTop,
        scrollPadding: getComputedStyle(owner).scrollPaddingTop,
        inset: getComputedStyle(element).top,
        field: owner.querySelector('[aria-label="IACUC 编号"]')!.getBoundingClientRect().toJSON(),
      };
    });
    await expect
      .poll(
        async () =>
          (await requiredField.boundingBox())!.y -
          ((await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height),
        { message: JSON.stringify(anchorGeometry) },
      )
      .toBeGreaterThanOrEqual(0);
    await workspace.evaluate((owner) => owner.scrollTo({ top: 700, behavior: "instant" }));
    // Both layouts validate the room first. Without any rooms the mobile
    // picker is disabled, so keyboard focus continues to the IACUC field.
    const room = page.getByRole(width < 768 ? "button" : "combobox", { name: "房间号", exact: true });
    const validationTarget = (await room.isEnabled()) ? room : requiredField;
    await toolbar.getByRole("button", { name: "保存统计表", exact: true }).click();
    await expect(validationTarget).toBeFocused();
    await expect
      .poll(
        async () =>
          (await validationTarget.boundingBox())!.y -
          ((await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height),
      )
      .toBeGreaterThanOrEqual(0);
    await testInfo.attach(`restored-scroll-offsets-${width}`, {
      body: JSON.stringify({ offsets: await offsets(), anchorGeometry }),
      contentType: "application/json",
    });
  }
  await openNavigationEntry(page, "检疫管理", "检疫批次");
  await expect(toolbar).toHaveCount(0);
  expect(await offsets()).toEqual({ padding: "17px", offset: "21px" });
});

test(
  "quantity entry remembers the animal-count switch and snoozes its weekly reminder",
  compatibilityCase("quantity-animal-reminder"),
  async ({ page, browserName }, testInfo) => {
    // Keep the real preference and clock across both steps, including four round trips
    // through the saved list. On WebKit budget each step separately.
    if (browserName === "webkit") test.setTimeout(60_000);
    await page.setViewportSize({ width: 1325, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.setFixedTime(new Date("2026-11-18T12:00:00Z"));
    await expect(
      await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
    ).toBeOK();
    await seedTestInfrastructure(page.request);
    await page.goto("/app");
    const reminder = page.getByText("建议开启「动物数量」", { exact: true });
    const guide = page.getByRole("group", { name: "动物数量录入指引" });
    const popup = page.locator(".ant-popover").filter({ has: guide });
    const save = page.getByRole("button", { name: "保存统计表", exact: true });
    const toggle = page.getByRole("switch", { name: "动物数量", exact: true });
    const animals = page.getByLabel("第 1 行结余总数", { exact: true });
    const sheetWrites: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/quantity-sheets")) {
        sheetWrites.push(request.method());
      }
    });
    const reenter = async () => {
      // A display preference alone must not trigger the unsaved-draft guard.
      await openSavedQuantitySheets(page);
      await expect(page.getByRole("group", { name: "已保存统计表操作", exact: true })).toBeVisible();
      await expect(reminder).toBeHidden();
      await openQuantityEntry(page);
      await expect(page.locator("#quantity-sheet-entry-form")).toBeVisible();
    };

    await test.step(
      "Remember explicit choices when leaving and reopening a new sheet",
      async () => {
        await openQuantityEntry(page);
        await expect(page.locator("#quantity-sheet-entry-form")).toBeVisible();
        await expect(reminder).toBeVisible();
        await expect(toggle).not.toBeChecked();
        await expect(guide).toBeInViewport({ ratio: 1 });
        await expect(popup).toHaveCSS("opacity", "1");
        await save.click({ trial: true });
        await page.screenshot({ path: testInfo.outputPath("quantity-animal-reminder.png") });
        await page.getByRole("button", { name: "立即开启", exact: true }).click();
        await expect(toggle).toBeChecked();
        await expect(animals).toBeVisible();
        await expect(reminder).toBeHidden();
        await reenter();
        await expect(toggle).toBeChecked();
        await expect(reminder).toBeHidden();

        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await expect(animals).toHaveCount(0);
        await expect(reminder).toBeHidden();
        await reenter();
        await expect(reminder).toBeVisible();
        expect(sheetWrites).toEqual([]);
      },
      { timeout: 30_000 },
    );

    await test.step(
      "Reopen the mobile guide next week and retain the choice after reload and room selection",
      async () => {
        await page.getByText("本周不再提示", { exact: true }).click();
        await expect(reminder).toBeHidden();
        await reenter();
        await expect(toggle).not.toBeChecked();
        await expect(reminder).toBeHidden();
        // The new week starts at Monday 00:00 Beijing time, even on a device in another timezone.
        await page.clock.setFixedTime(new Date("2026-11-22T16:00:00Z"));
        await reenter();
        await expect(reminder).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(guide).toBeInViewport({ ratio: 1 });
        await expect(popup).toHaveCSS("opacity", "1");
        await save.click({ trial: true });
        await page.screenshot({ path: testInfo.outputPath("quantity-animal-reminder-mobile.png") });
        await guide.getByRole("button", { name: "关闭指引，本周不再提示" }).click();
        await expect(reminder).toBeHidden();
        await page.reload();
        await expect(page.locator("#quantity-sheet-entry-form")).toBeVisible();
        await expect(toggle).not.toBeChecked();
        await expect(reminder).toBeHidden();
        // A manual choice must take precedence over the Zhujiang room default.
        await page.setViewportSize({ width: 1325, height: 900 });
        await page.getByRole("combobox", { name: "房间号", exact: true }).click();
        await page.locator(".ant-select-dropdown:visible").getByText("8014", { exact: true }).click();
        await expect(page.getByRole("textbox", { name: "房间管理员", exact: true })).toHaveValue("E2E 房间管理员");
        await expect(toggle).not.toBeChecked();
        await expect(reminder).toBeHidden();
        expect(sheetWrites).toEqual([]);
      },
      { timeout: 30_000 },
    );
  },
);
