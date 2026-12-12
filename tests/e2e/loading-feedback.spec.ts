import { compatibilityCase } from "./compatibilityCases";
import { expect, openNavigationEntry, test } from "./fixtures";
import { randomUUID } from "node:crypto";

test(
  "batch search retains rows, recovers from failure, and loads the catalog when creating a record",
  compatibilityCase("batch-loading-retry"),
  async ({ page }) => {
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByLabel("用户名", { exact: true })).toBeHidden();
    const batchName = `refresh-${randomUUID()}`;
    const created = await page.request.post("/api/quarantine/batches", {
      data: {
        item: { id: randomUUID(), name: batchName, sources: [{ id: "s", supplier: "哨兵鼠", species: "小鼠" }] },
      },
    });
    expect(created.ok()).toBe(true);
    await openNavigationEntry(page, "检疫管理", "检疫批次");
    await page.getByRole("tab", { name: "检疫批次列表", exact: true }).click();
    const row = page.getByRole("row").filter({ hasText: batchName });
    await expect(row).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let fail = true;
    await page.route("**/api/quarantine/batches?*", async (route) => {
      await gate;
      if (fail) await route.fulfill({ status: 503, json: { error: "测试暂时不可用" } });
      else await route.fallback();
    });
    const search = page.getByRole("searchbox", { name: "搜索检疫批次", exact: true });
    await search.fill(batchName);
    await search.press("Enter");
    await expect(page.getByText("正在更新，暂显示上次结果", { exact: true })).toBeVisible();
    await expect(row).toBeVisible();
    await expect(search).toBeEnabled();
    release();
    await expect(page.getByText("测试暂时不可用，暂显示上次结果", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "查看", exact: true })).toBeDisabled();
    await expect(row.getByRole("button", { name: "编辑", exact: true })).toBeDisabled();
    fail = false;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "查看", exact: true })).toBeEnabled();
    await row.getByRole("button", { name: "查看", exact: true }).click();
    await expect(page.getByRole("button", { name: "编辑检疫批次", exact: true })).toBeVisible();
    await openNavigationEntry(page, "检疫管理", "寄生虫检测");
    await page.getByRole("button", { name: "新建检测记录", exact: true }).click();
    const batchSearch = page.getByRole("searchbox", { name: "搜索待填写检疫批次", exact: true });
    await batchSearch.fill(batchName);
    await batchSearch.press("Enter");
    const catalogLoaded = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/quarantine/catalog",
    );
    await page.getByRole("row").filter({ hasText: batchName }).getByRole("button", { name: "选择并填写" }).click();
    expect((await catalogLoaded).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "保存检测草稿", exact: true })).toBeVisible();
  },
);

test.describe("batch pagination on mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the displayed page and its actions follow the displayed data", async ({ page }) => {
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await openNavigationEntry(page, "检疫管理", "检疫批次");

    const batches = Array.from({ length: 11 }, (_, index) => ({
      id: `batch-${index}`,
      name: `测试批次 ${index + 1}`,
      sources: [],
    }));
    let allowPageTwo = false;
    let allowSearch = false;
    await page.route("**/api/quarantine/batches?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const offset = Number(query.get("offset"));
      const limit = Number(query.get("limit"));
      expect(limit).toBe(10);
      expect([0, 10]).toContain(offset);
      if (query.get("search") && !allowSearch) {
        await route.fulfill({ status: 403, json: { error: "当前无法查看检疫批次" } });
      } else if (offset && !allowPageTwo) {
        await route.fulfill({ status: 503, json: { error: "第二页暂不可用" } });
      } else {
        const matches = query.get("search") ? [] : batches;
        const items = matches.slice(offset, offset + limit);
        await route.fulfill({ json: { items, page: { limit, offset, total: matches.length } } });
      }
    });

    await page.getByRole("tab", { name: "检疫批次列表", exact: true }).click();
    const cards = page.locator('[data-ui="mobile-record-list"] article');
    const first = cards.first();
    const pager = page.getByRole("group", { name: "列表分页" });
    await expect(cards).toHaveCount(10);
    await expect(first).toContainText("测试批次 1");
    await expect(first).toBeVisible();
    await pager.getByRole("button", { name: "下一页" }).click();
    await expect(page.getByText("第二页暂不可用，暂显示上次结果", { exact: true })).toBeVisible();
    await expect(pager.getByRole("button", { name: "第 1 页，共 2 页" })).toBeVisible();
    await expect(cards).toHaveCount(10);
    await expect(first).toContainText("测试批次 1");
    await expect(first.getByRole("button", { name: "查看", exact: true })).toBeDisabled();

    allowPageTwo = true;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(pager.getByRole("button", { name: "第 2 页，共 2 页" })).toBeVisible();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("测试批次 11");

    const search = page.getByRole("searchbox", { name: "搜索检疫批次", exact: true });
    await search.fill("无匹配");
    await search.press("Enter");
    await expect(page.getByText("当前无法查看检疫批次", { exact: true })).toBeVisible();
    await expect(cards).toHaveCount(0);
    await expect(pager).toHaveCount(0);

    allowSearch = true;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(page.getByText("暂无匹配的检疫批次", { exact: true })).toBeVisible();
    await expect(pager.getByRole("button", { name: "第 1 页，共 1 页" })).toBeDisabled();
    await expect(page.getByText("当前无法查看检疫批次", { exact: true })).toHaveCount(0);
  });
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 844, height: 390 },
  { width: 390, height: 844 },
]) {
  test.describe(`loading feedback ${size.width}`, () => {
    const mobile = size.width < 768;
    test.use({ hasTouch: size.width === 390 });
    test("cold placeholder and retained refresh remain operable", async ({ page }, testInfo) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: size.width === 1180 ? "dark" : "light" });
      let release!: () => void;
      let responseGate = new Promise<void>((resolve) => (release = resolve));
      const requests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/quarantine/")) requests.push(request.url());
      });
      await page.route("**/api/quarantine/sources?*", async (route) => {
        const limit = Number(new URL(route.request().url()).searchParams.get("limit"));
        expect(limit).toBe(mobile ? 10 : 20);
        await responseGate;
        await route.fulfill({ json: { items: [], page: { total: 0, limit, offset: 0 } } });
      });
      await page.goto("/app");
      await page.getByLabel("用户名", { exact: true }).fill("admin");
      await page.getByLabel("密码", { exact: true }).fill("admin123");
      await page.getByRole("button", { name: "登录", exact: true }).click();
      await openNavigationEntry(page, "检疫管理", "检疫批次");
      const skeleton = page.getByRole("status", { name: "待检疫列表正在加载" });
      await expect(skeleton).toBeVisible();
      const placeholders = mobile ? ".mobile-list-skeleton .adm-skeleton" : ".page-skeleton-table .ant-skeleton-input";
      await expect(skeleton.locator(placeholders)).toHaveCount(mobile ? 12 : 44);
      const buttonStyle = await page.getByRole("button", { name: "新建检疫批次", exact: true }).evaluate((button) => ({
        height: button.getBoundingClientRect().height,
        transition: getComputedStyle(button).transitionDuration,
      }));
      const styles = await skeleton.evaluate((element, buttonStyle) => {
        const grid = element.querySelector(".page-skeleton-table-row, .mobile-list-skeleton")!;
        const control = document
          .querySelector('[aria-label="检疫池接收起始日期"]')!
          .closest('.ant-picker, [data-ui="mobile-field-trigger"]')!;
        return {
          display: getComputedStyle(grid).display,
          columns: getComputedStyle(grid).gridTemplateColumns,
          gap: getComputedStyle(grid).gap,
          minWidth: getComputedStyle(grid).minWidth,
          position: getComputedStyle(element).position,
          zIndex: getComputedStyle(element).zIndex,
          overflow: document.documentElement.scrollWidth > innerWidth,
          inputHeight: control.getBoundingClientRect().height,
          buttonHeight: buttonStyle.height,
          animation: getComputedStyle(element.querySelector(".ant-skeleton-input, .adm-skeleton")!, "::after")
            .animationName,
          transition: buttonStyle.transition,
        };
      }, buttonStyle);
      expect(styles.overflow).toBe(false);
      expect(styles.inputHeight).toBe(mobile ? 44 : 32);
      expect(styles.buttonHeight).toBe(mobile ? 44 : 32);
      expect(styles.animation).toBe("none");
      await testInfo.attach("loading-computed-style", {
        body: JSON.stringify(styles),
        contentType: "application/json",
      });
      await page.screenshot({ path: testInfo.outputPath("loading.png"), fullPage: true });
      expect(requests.some((url) => /\/quarantine\/(catalog|batches)/.test(url))).toBe(false);
      release();
      await expect(skeleton).toBeHidden();
      responseGate = new Promise<void>((resolve) => (release = resolve));
      if (mobile) {
        await page.getByRole("button", { name: "检疫池范围", exact: true }).click();
        const scopePicker = page.getByRole("dialog", { name: "检疫池范围", exact: true });
        await scopePicker.getByRole("button", { name: "选择下一项：全部已接收动物", exact: true }).press("Enter");
        await expect(
          scopePicker.getByRole("button", { name: "当前选择的是：全部已接收动物", exact: true }),
        ).toBeAttached();
        await scopePicker.getByRole("button", { name: "确定", exact: true }).press("Enter");
      } else {
        await page.getByRole("combobox", { name: "检疫池范围" }).click();
        await page.getByTitle("全部已接收动物", { exact: true }).click();
      }
      await expect(page.getByText("正在更新，暂显示上次结果", { exact: true })).toBeVisible();
      await expect(skeleton).toBeHidden();
      await expect(page.locator(mobile ? '[data-ui="mobile-record-list"]' : ".ant-table")).toBeVisible();
      const label = "检疫池接收起始日期";
      await page.getByRole(mobile ? "button" : "textbox", { name: label, exact: true }).click();
      const picker = mobile
        ? page.getByRole("dialog", { name: label }).locator(".adm-popup-body")
        : page.locator(".ant-picker-dropdown").filter({ visible: true });
      await expect(picker).toBeInViewport();
      await page.keyboard.press("Escape");
      await page.screenshot({ path: testInfo.outputPath("refresh.png"), fullPage: true });
      release();
      await expect(page.getByText("正在更新，暂显示上次结果", { exact: true })).toBeHidden();
    });
  });
}
