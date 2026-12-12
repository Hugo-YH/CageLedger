import { writeFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";
import { expect, openIntakeEntry, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";

const destination = "已保存数量统计表";
const picker = (page: Page) => page.getByRole("combobox", { name: "搜索并前往页面", exact: true });
const title = (page: Page) => page.locator('[data-ui="workspace"] .app-command-bar-title-page').first();
const origin = (page: Page) => page.getByRole("button", { name: "刷新页面", exact: true });
const capture = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ path: info.outputPath("flow-" + name + ".png") });

async function search(page: Page, term: string) {
  await expect(picker(page)).toHaveCount(0);
  await origin(page).focus();
  const initialY = (await title(page).boundingBox())?.y;
  await page.keyboard.press("Control+k");
  const input = picker(page);
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(input).toBeInViewport({ ratio: 1 });
  expect((await title(page).boundingBox())?.y).toBe(initialY);
  await input.fill(term);
  return page.locator(".ant-select-dropdown:visible");
}

async function enterSavedList(page: Page) {
  const popup = await search(page, destination);
  await expect(popup.locator(".ant-select-item-option-content")).toHaveText(["饲养费管理 / " + destination]);
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-ui="desktop-navigation"]')).toHaveCount(0);
}

async function watchMotion(page: Page) {
  return page.evaluateHandle(() => {
    const events: { part: string; name: string; type: string; atMs: number; elapsedMs: number; duration: string }[] =
      [];
    for (const type of ["animationstart", "animationend", "animationcancel"]) {
      document.addEventListener(type, (raw) => {
        const { target, animationName, elapsedTime } = raw as AnimationEvent;
        if (!(target instanceof HTMLElement)) return;
        let part = "";
        if (target.matches(".ant-popover") && target.querySelector('[data-ui="data-table-filter"]')) part = "filter";
        if (target.matches(".ant-select-dropdown")) part = "picker";
        if (target.matches(".ant-modal")) part = "dialog";
        if (part)
          events.push({
            part,
            type,
            name: animationName,
            atMs: performance.now(),
            elapsedMs: elapsedTime * 1000,
            duration: getComputedStyle(target).animationDuration,
          });
      });
    }
    return events;
  });
}

async function measureHeader(page: Page) {
  const metrics = await page.locator('[data-ui="workspace"]').evaluate((root) => {
    const sidebar = document.querySelector('[data-ui="sidebar"]')!.getBoundingClientRect();
    const bar = root.querySelector('[data-ui="workspace-toolbar"]')!.getBoundingClientRect();
    return {
      width: innerWidth,
      height: innerHeight,
      pixelRatio: devicePixelRatio,
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      gap: bar.left - sidebar.right,
      top: bar.top - root.getBoundingClientRect().top,
      rightMargin: innerWidth - bar.right,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(metrics.gap).toBeGreaterThanOrEqual(0);
  expect(metrics.top).toBeLessThanOrEqual(24);
  expect(metrics.rightMargin).toBeGreaterThanOrEqual(0);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  return metrics;
}

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.beforeEach(({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
  });

  for (const role of ["admin", "staff"] as const) {
    const reducedMotion = role === "staff" ? "reduce" : "no-preference";
    test(
      "desktop navigation and keyboard filter for " + role + " with motion " + reducedMotion,
      async ({ page }, info) => {
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.emulateMedia({ reducedMotion, colorScheme: role === "staff" ? "dark" : "light" });
        await prepareCoverage(page, role);
        await page.goto("/app");
        await expect(title(page)).toHaveText("实验动物笼位管理与计费系统");
        await expect(page.getByRole("navigation", { name: "当前位置" })).toHaveCount(0);
        const sidebar = page.locator('[data-ui="sidebar"]');
        const assistant = page.getByRole("button", { name: "打开 CageLedger 助手" });
        await expect(assistant).toHaveCount(1);
        await expect(assistant).toHaveCSS("position", "fixed");
        await expect(assistant).toBeInViewport({ ratio: 1 });
        const initial = (await assistant.boundingBox())!;
        expect(1366 - initial.x - initial.width).toBeLessThanOrEqual(32);
        expect(768 - initial.y - initial.height).toBeLessThanOrEqual(32);
        await sidebar.getByRole("button", { name: "隐藏导航栏" }).click();
        await expect(sidebar).toHaveCSS("width", "64px");
        await expect(assistant).toHaveText("");
        expect(await assistant.boundingBox()).toEqual(initial);
        await capture(page, info, role + "-collapsed");
        await sidebar.getByRole("button", { name: "展开导航栏" }).click();
        await expect(sidebar).toHaveCSS("width", "248px");
        const popup = await search(page, "工作人员管理");
        if (role === "admin") {
          await expect(popup.locator(".ant-select-item-option-content")).toHaveText([
            "系统设置 / 人员与账号 / 工作人员管理",
          ]);
        } else {
          await expect(popup).toContainText("没有匹配的页面");
          await picker(page).fill("汇总导出");
          await expect(popup).toContainText("没有匹配的页面");
          await expect(popup.locator(".ant-select-item-option")).toHaveCount(0);
          expect((await page.request.get("/api/users")).status()).toBe(403);
        }
        await capture(page, info, role + "-permissions");
        await page.keyboard.press("Escape");
        await expect(picker(page)).toHaveCount(0);
        await expect(origin(page)).toBeFocused();
        await expect(title(page)).toHaveText("实验动物笼位管理与计费系统");

        const motion = await watchMotion(page);
        await enterSavedList(page);
        await expect(title(page)).toHaveText(destination);
        const list = page.locator(".quantity-saved-list");
        const trigger = list.getByRole("button", { name: "筛选IACUC", exact: true });
        await trigger.focus();
        await page.keyboard.press("Enter");
        const panel = page.getByRole("group", { name: "筛选IACUC选项", exact: true });
        const field = panel.locator("input.ant-input");
        await expect(field).toHaveAccessibleName("搜索IACUC筛选选项");
        await expect(field).toBeFocused();
        await page.keyboard.insertText("Z2099123");
        const choice = panel.getByRole("checkbox", { name: /Z2099123/ });
        await expect(choice).toBeVisible();
        await capture(page, info, role + "-filter");
        // Ant's clear and search buttons can precede the first checkbox.
        for (let i = 0; i < 5 && !(await choice.evaluate((node) => node === document.activeElement)); i++) {
          await page.keyboard.press("Tab");
        }
        await expect(choice).toBeFocused();
        await page.keyboard.press("Space");
        await expect(choice).toBeChecked();
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveAttribute("aria-pressed", "true");
        const rows = list.locator("tbody tr[data-row-key]");
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Z2099123");
        await capture(page, info, role + "-focused");
        const header = await measureHeader(page);
        expect(header.reduced).toBe(reducedMotion === "reduce");
        const events = await motion.jsonValue();
        await writeFile(
          info.outputPath("flow-" + role + ".json"),
          JSON.stringify({ role, reducedMotion, header, events }, null, 2),
        );
        if (header.reduced) {
          expect(events.filter((event) => event.elapsedMs > 1)).toEqual([]);
        } else {
          expect(events).toContainEqual(expect.objectContaining({ part: "filter", type: "animationstart" }));
          expect(
            events.some((event) => event.part === "filter" && event.type === "animationend" && event.elapsedMs > 1),
          ).toBe(true);
        }
      },
    );
  }

  test.describe("desktop draft protection at 1440x900 equivalent 125% scale", () => {
    // Reproduce the effective CSS viewport and DPR, without modifying application CSS.
    test.use({ viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1.25 });
    test("desktop navigation keeps the draft until explicit discard and respects input and dialog focus", async ({
      page,
    }, info) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await prepareCoverage(page, "admin");
      await page.goto("/app");
      await openIntakeEntry(page);
      const draft = page.getByLabel("预约消息", { exact: true });
      const text = "尚未提交的预约，请保留草稿";
      await draft.fill(text);
      await page.keyboard.press("Control+k");
      await expect(draft).toBeFocused();
      await expect(picker(page)).toHaveCount(0);
      const motion = await watchMotion(page);
      await enterSavedList(page);
      const guard = page.getByRole("dialog", { name: "离开并放弃未保存的修改？", exact: true });
      const keep = guard.getByRole("button", { name: "继续编辑", exact: true });
      await expect(keep).toBeInViewport();
      await expect
        .poll(async () =>
          (await motion.jsonValue()).some((event) => event.part === "dialog" && event.type === "animationend"),
        )
        .toBe(true);
      await keep.focus();
      await page.keyboard.press("Control+k");
      await expect(keep).toBeFocused();
      await capture(page, info, "draft-guard");
      await page.keyboard.press("Enter");
      await expect(guard).toBeHidden();
      await expect(page.locator('[data-ui="workspace"]').getByText("预约消息识别", { exact: true })).toBeVisible();
      await expect(draft).toHaveValue(text);
      await expect(origin(page)).toBeFocused();
      await capture(page, info, "draft-retained");
      await enterSavedList(page);
      await guard.getByRole("button", { name: "放弃修改并离开", exact: true }).click();
      await expect(guard).toBeHidden();
      await expect(title(page)).toHaveText(destination);
      await expect(page.locator(".quantity-saved-list tbody tr[data-row-key]").first()).toBeVisible();
      await expect(draft).toHaveCount(0);
      await capture(page, info, "scale-125");
      const header = await measureHeader(page);
      const events = await motion.jsonValue();
      await writeFile(info.outputPath("flow-draft.json"), JSON.stringify({ header, events }, null, 2));
      expect(events).toContainEqual(expect.objectContaining({ part: "dialog", type: "animationstart" }));
    });
  });
}
