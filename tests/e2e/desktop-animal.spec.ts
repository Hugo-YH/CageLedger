import { expect, openNavigationEntry, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test("room operator navigates cages and reviews published checks without writing any animal records", async ({
    page,
  }, info) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(15000);
    await prepareCoverage(page, "staff");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    const capture = async (name: string) => {
      const workspace = page.locator('[data-ui="workspace"]');
      expect(await workspace.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath("flow-animal-" + name + ".png"), animations: "disabled" });
    };
    const writes: string[] = [];
    const catalogReads: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/animal-inspection-catalog")) catalogReads.push(url);
      if (
        request.method() !== "GET" &&
        /^\/api\/(animal-inspection|cage-slots|occupancies|placement-tasks)/.test(url.pathname)
      )
        writes.push(url.pathname);
    });
    await page.goto("/app");
    await test.step("follow the displayed rack grid without selecting a slot", async () => {
      await page.getByRole("menuitem", { name: /笼位管理/ }).click();
      await page.getByRole("button", { name: "珠江新城小鼠饲养间", exact: true }).click();
      const map = page.getByRole("region", { name: "房间笼架布局" });
      const rack = map.getByRole("button", { name: /^小鼠 01 号笼架/ });
      await rack.press("Enter");
      await expect(page.getByRole("button", { name: "恢复房间图比例" })).toHaveText("300%");
      const slot = (name: string) => map.getByRole("button", { name: new RegExp("-01-" + name + "，") });
      await slot("A1").press("ArrowRight");
      await expect(slot("B1")).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(slot("B2")).toBeFocused();
      await expect(map.locator('[data-cage-slot-id][aria-pressed="true"]')).toHaveCount(0);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await capture("rack-keyboard");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "恢复房间图比例" })).toHaveText("100%");
      await expect(rack).toBeFocused();
    });
    await test.step("find an item by code or name in the selected published version", async () => {
      await openNavigationEntry(page, "动物管理", "巡检标准");
      const trigger = page.getByRole("button", { name: "查看基础评估条目", exact: true });
      await expect(trigger).toBeVisible();
      await expect(page.getByRole("button", { name: "编辑目录", exact: true })).toHaveCount(0);
      expect(catalogReads.every((url) => url.searchParams.get("view") === "summary")).toBe(true);
      const [result] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === "/api/animal-inspection-catalog" && url.searchParams.has("version");
        }),
        trigger.press("Enter"),
      ]);
      expect(result.ok()).toBe(true);
      const { version, nodes } = await result.json();
      expect(new URL(result.url()).searchParams.get("version")).toBe(version.version);
      const item = nodes.find(
        (node: { moduleCode: string; nodeType: string }) =>
          node.moduleCode === "basicAssessment" && node.nodeType === "ITEM",
      );
      const drawer = page.getByRole("dialog").filter({ hasText: "基础评估 · 巡检条目" });
      await expect(drawer).toContainText(version.version);
      const search = drawer.getByRole("textbox", { name: "查找巡检条目" });
      await search.fill(item.code);
      await expect(drawer.getByText(item.name, { exact: true }).first()).toBeVisible();
      await search.fill("无匹配条目_12345");
      await expect(drawer.getByText("没有匹配的巡检条目")).toBeVisible();
      await search.fill(item.name);
      await expect(drawer.getByText(item.code, { exact: true })).toBeVisible();
      await capture("catalog-search");
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(trigger).toBeFocused();
    });
    await test.step("use the actual server filter and preserve the sorted column in compact mode", async () => {
      await openNavigationEntry(page, "动物管理", "巡检记录");
      const panel = page.locator(".inspection-list-panel");
      const filters = page.getByRole("group", { name: "巡检记录操作筛选", exact: true });
      const column = (name: string) => panel.getByRole("columnheader").filter({ hasText: name });
      await expect(column("更新时间")).toHaveAttribute("aria-sort", "descending");
      const [result] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === "/api/animal-inspections" && url.searchParams.get("status") === "draft";
        }),
        filters.getByText("草稿", { exact: true }).click(),
      ]);
      expect(result.ok()).toBe(true);
      await filters.getByText("紧凑", { exact: true }).click();
      await expect(panel.locator(".ant-table-small")).toBeVisible();
      const settings = filters.getByRole("button", { name: /^列设置/ });
      await settings.click();
      const choices = page.getByRole("group", { name: "可选列" });
      await expect(choices.getByRole("checkbox", { name: /更新时间/ })).toBeDisabled();
      const optional = choices.getByRole("checkbox", { name: "评估模块" });
      await optional.uncheck();
      await expect(column("评估模块")).toHaveCount(0);
      await capture("record-columns");
      await optional.press("Escape");
      await expect(settings).toBeFocused();
      await filters.getByRole("button", { name: "清除全部筛选" }).click();
      await expect(filters.getByText("全部巡检记录", { exact: true })).toBeVisible();
    });
    await test.step("locate the first pending answer without changing its conclusion", async () => {
      await openNavigationEntry(page, "动物管理", "动物巡检");
      const locate = page.getByRole("button", { name: "定位待确认项", exact: true });
      const pending = page
        .locator('.inspection-module-card[data-module="basicAssessment"] .inspection-node[data-needs-answer]')
        .first();
      await locate.press("Enter");
      await expect(pending).toBeFocused();
      await expect(pending.getByRole("button", { name: "正常", exact: true })).toHaveAttribute("aria-pressed", "false");
      const firstName = await pending.getAttribute("aria-label");
      await page.keyboard.press("Tab");
      await expect(pending.getByRole("button").first()).toBeFocused();
      await pending.getByRole("button", { name: "正常", exact: true }).click();
      await expect(page.locator(".inspection-entry-progress")).toContainText("已确认 1/");
      await locate.press("Enter");
      await expect(pending).toBeFocused();
      expect(await pending.getAttribute("aria-label")).not.toBe(firstName);
      await expect(pending).toBeInViewport();
      const section = page
        .locator('.inspection-module-card[data-module="basicAssessment"] .inspection-section')
        .first();
      await section.getByRole("button", { expanded: true }).click();
      await expect(pending).toBeHidden();
      await locate.click();
      await expect(pending).toBeFocused();
      await expect(pending).toBeInViewport();
      await expect(pending.getByRole("button", { name: "正常", exact: true })).toHaveAttribute("aria-pressed", "false");
      await capture("pending-check");
    });
    expect(writes).toEqual([]);
  });
}
