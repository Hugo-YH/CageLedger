import { writeFile } from "node:fs/promises";
import { expect, openSavedQuantitySheets, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { measureScroll } from "./mobileCoverageProbe";

// Only the paged list is synthetic. Never write a generated ID to any real endpoint.
if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test("desktop quantity list handles 10000 results, page limits, mixed locks and scope changes", async ({
    page,
  }, info) => {
    test.setTimeout(150_000);
    page.setDefaultTimeout(20_000);
    await prepareCoverage(page, "admin");
    await page.setViewportSize({ width: 1366, height: 768 });
    const total = 10000;
    const idReads: number[] = [];
    const pages: { limit: number; offset: number; count: number }[] = [];
    const unexpected: string[] = [];
    const firstPi = "大规模显示验证用合成课题组".repeat(5);
    const sample = await page.request.get("/api/quantity-sheets?view=summary&limit=1&offset=0");
    await expect(sample).toBeOK();
    const template = (await sample.json()).items[0];
    expect(template?.id).toBeTruthy();
    await page.route("**/api/quantity-sheets**", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET" || url.pathname.includes("load-test-")) {
        unexpected.push(route.request().method() + " " + url.pathname);
        return route.abort();
      }
      if (url.pathname !== "/api/quantity-sheets") return route.continue();
      const params = url.searchParams;
      const filtered = Boolean(JSON.parse(params.get("columnFilters") ?? "{}").iacuc?.length);
      const count = filtered ? 1 : total;
      const offset = Number(params.get("offset") ?? 0);
      const limit = Number(params.get("limit") ?? 10);
      const ids = params.get("view") === "ids";
      if (ids) idReads.push(offset);
      else pages.push({ limit, offset, count });
      const items = Array.from({ length: Math.min(limit, count - offset) }, (_, i) => {
        const n = i + offset;
        const id = "load-test-" + n;
        if (ids) return { id };
        return {
          ...template,
          id,
          iacuc: "L" + (9000000 + n),
          pi: n === 0 ? firstPi : "测试组" + n,
          roomName: n % 2 ? "模拟房间" : "长名称显示验证合成饲养间".repeat(3),
          manager: n % 4 ? "模拟登记员" : "",
          lockedForSettlement: n % 3 === 0,
        };
      });
      return route.fulfill({
        json: {
          items,
          page: {
            total: count,
            limit,
            offset,
            hasMore: offset + items.length < count,
          },
        },
      });
    });
    await page.route("**/api/filter-options?**", (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("list") !== "quantity-sheets" || params.get("column") !== "iacuc") return route.continue();
      return route.fulfill({
        json: { items: ["L9000000", "L9000001"].map((value) => ({ value, label: value, count: 1 })) },
      });
    });
    await page.goto("/app");
    const start = Date.now();
    await openSavedQuantitySheets(page);
    const list = page.locator(".quantity-saved-list");
    const rows = list.locator("tr.ant-table-row");
    await expect(rows).toHaveCount(10);
    await expect(rows.first()).toContainText("L9000000");
    const readyMs = Date.now() - start;
    const full = rows.first().getByRole("button", { name: "查看完整内容：" + firstPi, exact: true });
    await full.press("Enter");
    await expect(page.locator(".ant-popover:visible")).toContainText(firstPi);
    await expect(full).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".ant-popover:visible")).toHaveCount(0);
    const change = Date.now();
    await page.getByLabel("每页显示条数", { exact: true }).first().click();
    await page.getByRole("option", { name: "100 条/页", exact: true }).click();
    await expect(rows).toHaveCount(100);
    await expect(rows.last()).toContainText("L9000099");
    await expect(rows.first().getByRole("button", { name: "编辑", exact: true })).toBeDisabled();
    await expect(rows.nth(1).getByRole("button", { name: "编辑", exact: true })).toBeEnabled();
    const pageMs = Date.now() - change;
    await rows.first().evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const scroll = await measureScroll(list);
    expect(scroll.distance).toBeGreaterThan(1000);
    // A fixed action cell must give the same hover feedback as the record.
    const hovered = rows.nth(3);
    await hovered.getByRole("cell").nth(2).hover();
    await expect
      .poll(() =>
        hovered.evaluate((row) => {
          const cells = row.querySelectorAll("td");
          const background = getComputedStyle(cells[2]).backgroundColor;
          return (
            background === getComputedStyle(cells[cells.length - 1]).backgroundColor &&
            background !== getComputedStyle(row.nextElementSibling!.querySelectorAll("td")[2]).backgroundColor
          );
        }),
      )
      .toBe(true);
    const dimensions = await list.evaluate((el) => ({
      viewport: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      actionColumns: el.querySelectorAll("tr.ant-table-row > td:last-child").length,
      visibleRows: [...el.querySelectorAll("tr.ant-table-row")].filter((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      }).length,
    }));
    expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
    await page.screenshot({
      path: info.outputPath("flow-large-list.png"),
      animations: "disabled",
    });
    const toolbar = page.getByRole("group", {
      name: "已保存统计表操作",
      exact: true,
    });
    const header = list.getByRole("checkbox", {
      name: "全选当前筛选结果统计表",
      exact: true,
    });
    const selection = Date.now();
    await header.check();
    await expect(toolbar).toContainText("已选 10000 项", { timeout: 30000 });
    const selectMs = Date.now() - selection;
    expect(idReads.sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i * 100));
    await rows.nth(50).evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    const pinned = await list.evaluate((el) => {
      const head = el.querySelector(".ant-table-thead")!;
      const toolbar = document.querySelector(".quantity-saved-toolbar")!;
      const h = head.getBoundingClientRect();
      const t = toolbar.getBoundingClientRect();
      return {
        sticky: Boolean(el.querySelector(".ant-table-sticky-holder")),
        toolbarBottom: t.bottom,
        top: h.top,
        bottom: h.bottom,
        height: innerHeight,
      };
    });
    await page.screenshot({ path: info.outputPath("flow-large-list-pinned.png"), animations: "disabled" });
    expect(pinned.sticky).toBe(true);
    if (pinned.sticky) {
      expect.soft(pinned.top).toBeGreaterThanOrEqual(pinned.toolbarBottom - 1);
      expect.soft(pinned.top).toBeLessThanOrEqual(pinned.toolbarBottom + 1);
      expect.soft(pinned.bottom).toBeLessThan(pinned.height);
    }
    await rows.first().evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const startFilter = Date.now();
    await list.getByRole("button", { name: "筛选IACUC", exact: true }).click();
    const popup = page.locator(".table-filter-panel:visible");
    await popup.getByRole("checkbox", { name: "多选", exact: true }).check();
    await popup.getByRole("checkbox", { name: /L9000000/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(popup.getByRole("checkbox", { name: "多选", exact: true })).toBeChecked();
    await popup.getByRole("checkbox", { name: /L9000001/ }).click();
    await expect(popup.getByRole("checkbox", { name: /L9000001/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(list.getByRole("button", { name: "筛选IACUC", exact: true })).toBeFocused();
    await expect(rows).toHaveCount(1);
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    await expect(header).not.toBeChecked();
    const filterMs = Date.now() - startFilter;
    expect(unexpected).toEqual([]);
    await writeFile(
      info.outputPath("flow-large-list.json"),
      JSON.stringify(
        {
          readyMs,
          pageMs,
          selectMs,
          filterMs,
          dimensions,
          pinned,
          scroll,
          pages,
          idPageCount: idReads.length,
          total,
        },
        null,
        2,
      ),
    );
  });
}
