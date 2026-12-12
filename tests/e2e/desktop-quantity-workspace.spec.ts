import { writeFile } from "node:fs/promises";
import { expect, test, openSavedQuantitySheets } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { measureScroll } from "./mobileCoverageProbe";

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test("desktop quantity review from filter to update keeps the attachment", async ({ page }, info) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(15000);
    await prepareCoverage(page, "admin");
    await page.setViewportSize({ width: 1366, height: 768 });
    const capture = async (name: string) =>
      page.screenshot({ path: info.outputPath("pilot-" + name + ".png"), animations: "disabled" });
    const reads: string[] = [];
    let writes = 0;
    const id = "ms-sheet-24";
    const path = "/api/quantity-sheets/" + id;
    const original = await page.request.get(path + "/paper-attachment");
    await expect(original).toBeOK();
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname === path && r.method() === "PUT") writes++;
      if (url.pathname === "/api/quantity-sheets" && r.method() === "GET")
        reads.push(url.searchParams.get("offset") ?? "0");
    });
    await page.goto("/app");
    const started = Date.now();
    await openSavedQuantitySheets(page);
    const list = page.locator(".quantity-saved-list");
    const row = list.getByRole("row").filter({ hasText: "Z2099124" });
    await expect(row).toBeVisible();
    const ready = Date.now() - started;
    for (const width of [1440, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      await expect
        .poll(() =>
          list.locator(".ant-table-body, .ant-table-content").evaluate((el) => el.scrollWidth - el.clientWidth),
        )
        .toBeLessThanOrEqual(1);
    }
    await capture("records");
    const scroll = await measureScroll(list);
    const toolbar = page.getByRole("group", { name: "已保存统计表操作", exact: true });
    await page.getByRole("button", { name: "选择本页", exact: true }).click();
    await expect(toolbar).toContainText("已选 20 项");
    await page.getByRole("button", { name: "取消本页选择", exact: true }).click();
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    await row.getByRole("checkbox").check();
    await page.locator(".ant-pagination-item-2").click();
    await expect(row).toHaveCount(0);
    await expect(list.locator("tbody tr[data-row-key]")).toHaveCount(6);
    await expect(toolbar).toContainText("已选 1 项");
    await list.getByRole("checkbox", { name: "全选当前筛选结果统计表" }).check();
    await expect(toolbar).toContainText("已选 26 项");
    await capture("selection");
    await page.getByRole("button", { name: "筛选IACUC", exact: true }).click();
    const filter = page.locator(".table-filter-panel:visible");
    await filter.locator("input.ant-input").fill("Z2099124");
    const target = filter.getByRole("checkbox", { name: /Z2099124/ });
    await expect(target).toBeVisible();
    await capture("filter");
    const filtering = Date.now();
    await target.click();
    await expect(row).toBeVisible();
    await expect(
      list.getByRole("row").filter({ has: page.getByRole("button", { name: "编辑", exact: true }) }),
    ).toHaveCount(1);
    const filterMs = Date.now() - filtering;
    await filter.getByRole("button", { name: "完成", exact: true }).click();
    await expect(toolbar.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    await capture("filtered");
    await row.getByRole("button", { name: "预览", exact: true }).click();
    const preview = page.getByRole("dialog").filter({ has: page.locator(".quantity-stat-preview") });
    await expect(preview.locator(".quantity-stat-preview")).toContainText("Z2099124");
    await capture("preview");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑数量统计表", exact: true });
    await expect(editor).toBeVisible();
    const input = editor.getByLabel("第 1 行结余笼数", { exact: true });
    await input.focus();
    await input.press("Tab");
    const dismiss = editor.getByRole("button", { name: "关闭", exact: true });
    await dismiss.click();
    await expect(editor).toHaveCount(0);
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await input.fill("27");
    await dismiss.click();
    const guard = page.getByRole("dialog", { name: "离开并放弃未保存的修改？", exact: true });
    await expect(guard).toBeVisible();
    await capture("guard");
    await guard.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(guard).toBeHidden();
    await expect(input).toHaveValue("27");
    await capture("editor");
    const save = editor.getByRole("button", { name: "保存统计表", exact: true });
    await save.focus();
    const hint = page.getByRole("tooltip").filter({ hasText: /页 · \d+ 行/ });
    await expect(hint).toBeVisible();
    await save.press("Enter");
    const confirm = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
    await expect(confirm).toBeVisible();
    await expect(hint).toBeHidden();
    await capture("confirm");
    await confirm.getByRole("button", { name: "确认保存", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(row).toBeVisible();
    expect(writes).toBe(1);
    const saved = await page.request.get(path);
    expect((await saved.json()).item.rows[0].cageCount).toBe(27);
    const retained = await page.request.get(path + "/paper-attachment");
    await expect(retained).toBeOK();
    expect(await retained.body()).toEqual(await original.body());
    await capture("submitted");
    const settings = page.getByRole("button", { name: /^列设置/ });
    await settings.click();
    await page.getByText("紧凑", { exact: true }).click();
    const choices = page.getByRole("group", { name: "可选列" });
    const manager = choices.getByRole("checkbox", { name: "登记人员" });
    await manager.uncheck();
    await expect(list.getByRole("button", { name: "筛选登记人员" })).toHaveCount(0);
    await capture("columns");
    await manager.press("Escape");
    await expect(settings).toBeFocused();
    await page.reload();
    await expect(row).toBeVisible();
    await expect(list.locator(".ant-table-small")).toBeVisible();
    await expect(list.getByRole("button", { name: "筛选登记人员" })).toHaveCount(0);
    await settings.click();
    await choices.getByRole("button", { name: "恢复默认列和密度" }).click();
    await expect(list.getByRole("button", { name: "筛选登记人员" })).toBeVisible();
    await writeFile(info.outputPath("pilot.json"), JSON.stringify({ ready, filterMs, reads, writes, scroll }));
  });
}
