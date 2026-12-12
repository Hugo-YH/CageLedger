import { ensureTestInfrastructure, expect, openNavigationEntry, openQuantityEntry, test } from "./fixtures";
import type { Locator, Page, TestInfo } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

test("inspection remains usable when browser storage is denied", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("Storage denied", "SecurityError");
      },
    });
  });
  await login(page);
  await openNavigationEntry(page, "动物管理", "动物巡检");
  await expect(page.getByRole("button", { name: "基础评估说明" })).toBeVisible();
});

test("quantity date button works without native showPicker", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLInputElement.prototype, "showPicker", { configurable: true, value: undefined });
  });
  await login(page);
  await openQuantityEntry(page);
  const date = page.getByRole("textbox", { name: "第 1 行日期", exact: true });
  const dateButton = page.getByRole("button", { name: "选择第 1 行日期", exact: true });
  const calendar = page.locator(".quantity-date-calendar");
  await expect(dateButton).toHaveCSS("opacity", "0");
  await expect(dateButton).toHaveCSS("pointer-events", "none");
  await date.click();
  await expect(dateButton).toHaveCSS("opacity", "1");
  await expect(dateButton).toHaveCSS("pointer-events", "auto");
  await date.press("Alt+ArrowDown");
  await expect(calendar).toBeInViewport();
  await expect(dateButton).toHaveCSS("opacity", "1");
  await expect(calendar.getByRole("button", { name: await date.inputValue(), exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(dateButton).toBeFocused();
  await page.getByRole("textbox", { name: "月份", exact: true }).focus();
  await expect(dateButton).toHaveCSS("opacity", "0");
});

async function captureCalendar(page: Page, testInfo: TestInfo, calendar: Locator, panelSelector: string) {
  await testInfo.attach("calendar-geometry", {
    body: JSON.stringify(
      await calendar.evaluate((element, selector) => {
        const panel = element.closest(selector)!;
        const style = getComputedStyle(panel);
        return {
          rect: panel.getBoundingClientRect().toJSON(),
          display: style.display,
          position: style.position,
          zIndex: style.zIndex,
          overflow: element.scrollWidth > element.clientWidth,
        };
      }, panelSelector),
    ),
    contentType: "application/json",
  });
  await testInfo.attach("calendar-open", { body: await page.screenshot(), contentType: "image/png" });
}

async function mobilePicker(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name, exact: true });
  // The dialog hosts the portal. The bottom sheet is its visible, scrollable surface.
  await expect(dialog.locator(".adm-popup-body-position-bottom")).toBeInViewport({ ratio: 1 });
  await expect(dialog).toBeFocused();
  return dialog;
}

async function checkMobileQuantity(page: Page, testInfo: TestInfo, activate: (target: Locator) => Promise<void>) {
  const month = page.getByRole("button", { name: "月份", exact: true });
  await expect(month).toHaveText(/^\d{4}-\d{2}$/);
  const [year, monthNumber] = (await month.innerText()).split("-");
  // Use a previous year so the choice is valid even in January with a current-month maximum.
  const previousYear = Number(year) - 1;
  const selectedMonth = `${previousYear}-${monthNumber}`;
  await activate(month);
  const months = await mobilePicker(page, "月份");
  await months.getByRole("button", { name: `选择上一项：${previousYear} 年`, exact: true }).press("Enter");
  await expect(months.getByRole("button", { name: `当前选择的是：${previousYear} 年`, exact: true })).toBeAttached();
  await activate(months.getByRole("button", { name: "确定", exact: true }));
  await expect(months).toBeHidden();
  await expect(month).toHaveText(selectedMonth);
  await expect(month).toBeFocused();

  const label = "第 1 行日期";
  const date = page.getByRole("button", { name: label, exact: true });
  await expect(date).toHaveText(`${selectedMonth}-01`);
  const size = await date.boundingBox();
  expect(size?.height).toBeGreaterThanOrEqual(44);
  expect(size?.width).toBeGreaterThanOrEqual(44);
  await activate(date);
  const calendar = await mobilePicker(page, label);
  const day = { name: `${selectedMonth}-15`, exact: true };
  const confirm = calendar.getByRole("button", { name: "确认", exact: true });
  await activate(calendar.getByRole("button", day));
  await activate(confirm);
  await expect(calendar).toBeHidden();
  await expect(date).toHaveText(day.name);
  await expect(date).toBeFocused();

  await page.keyboard.press("Enter");
  await mobilePicker(page, label);
  await expect(calendar.locator(".adm-calendar-picker-view-cell-selected").getByRole("button", day)).toBeAttached();
  await captureCalendar(page, testInfo, calendar.locator(".adm-calendar-picker-view"), ".adm-popup-body");
  const next = calendar.getByRole("button", { name: `${selectedMonth}-16`, exact: true });
  await next.focus();
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await confirm.press("Enter");
  await expect(calendar).toBeHidden();
  await expect(date).toHaveText(`${selectedMonth}-16`);
  await expect(date).toBeFocused();
  await date.press("Enter");
  await mobilePicker(page, label);
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(date).toBeFocused();
  await expect(date).toHaveText(`${selectedMonth}-16`);

  const room = page.getByRole("button", { name: "房间号", exact: true });
  await activate(room);
  const rooms = await mobilePicker(page, "房间号");
  const current = rooms.getByRole("button", { name: /^当前选择的是：.+/ });
  const selectedRoom = (await current.getAttribute("aria-label"))!.slice("当前选择的是：".length);
  await activate(rooms.getByRole("button", { name: "确定", exact: true }));
  await expect(rooms).toBeHidden();
  await expect(room).toHaveText(selectedRoom);
  await expect(room).toBeFocused();
  await room.press("Enter");
  await mobilePicker(page, "房间号");
  await page.keyboard.press("Escape");
  await expect(rooms).toBeHidden();
  await expect(room).toBeFocused();
  await expect(room).toHaveText(selectedRoom);
}

for (const settings of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 1180, height: 900 },
  { name: "mobile", width: 760, height: 900 },
  { name: "landscape", width: 844, height: 390 },
  { name: "touch-dark", width: 390, height: 844, touch: true, dark: true },
  { name: "forced-colors", width: 1180, height: 900, contrast: true },
  { name: "high-dpi", width: 720, height: 450, scale: 2 },
]) {
  test.describe(settings.name, () => {
    test.use({ hasTouch: Boolean(settings.touch), deviceScaleFactor: settings.scale || 1 });
    test("shared overlays remain reachable with reduced motion", async ({ page }, testInfo) => {
      await page.setViewportSize({ width: settings.width, height: settings.height });
      await page.emulateMedia({
        reducedMotion: "reduce",
        colorScheme: settings.dark ? "dark" : "light",
        forcedColors: settings.contrast ? "active" : "none",
      });
      await login(page);
      const mobile = settings.width < 768;
      if (mobile) {
        await expect(page.getByRole("tab", { name: "更多", exact: true })).toBeVisible();
        await ensureTestInfrastructure(page);
      }
      await openQuantityEntry(page);
      const activate = async (locator: Locator) => (settings.touch ? locator.tap() : locator.click());
      if (mobile) {
        await checkMobileQuantity(page, testInfo, activate);
      } else {
        await activate(page.getByRole("textbox", { name: /月份/ }));
        const monthPanel = page.locator(".ant-picker-dropdown").filter({ visible: true });
        await expect(monthPanel).toBeInViewport(settings.height <= 500 ? { ratio: 1 } : undefined);
        await monthPanel.locator(".ant-picker-cell-in-view").first().click();
        await expect(monthPanel).toBeHidden();

        const dateButton = page.getByRole("button", { name: "选择第 1 行日期", exact: true });
        await expect(dateButton).toHaveCSS("height", "28px");
        await expect(dateButton).toHaveCSS("width", "28px");
        await activate(page.getByRole("textbox", { name: "第 1 行日期", exact: true }));
        await activate(dateButton);
        const calendar = page.locator(".quantity-date-calendar");
        await expect(calendar).toBeInViewport();
        await expect
          .poll(async () =>
            calendar.evaluate((element) => {
              const rect = element.closest(".ant-popover")!.getBoundingClientRect();
              return (
                rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight
              );
            }),
          )
          .toBe(true);
        const day = calendar.locator("td[title]:not(.ant-picker-cell-disabled)").filter({ hasText: /^15$/ });
        const selectedDate = await day.getAttribute("title");
        await day.click();
        await expect(page.getByRole("textbox", { name: "第 1 行日期", exact: true })).toHaveValue(selectedDate!);
        await expect(calendar).toBeHidden();
        await dateButton.focus();
        await page.keyboard.press("Enter");
        await expect(calendar).toBeInViewport();
        await captureCalendar(page, testInfo, calendar, ".ant-popover");
        await expect(calendar.getByRole("button", { name: selectedDate!, exact: true })).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(calendar).toBeHidden();
        await dateButton.press("Enter");
        await page.keyboard.press("Escape");
        await expect(calendar).toBeHidden();
        await expect(dateButton).toBeFocused();

        const select = page.getByRole("combobox", { name: "房间号", exact: true });
        await activate(select);
        await expect(page.locator(".ant-select-dropdown").filter({ visible: true })).toBeInViewport();
        await page.keyboard.press("Escape");
      }

      await openNavigationEntry(page, "动物管理", "动物巡检");
      const discard = page.getByRole("button", { name: "放弃修改并离开", exact: true });
      await expect(discard).toBeInViewport();
      await activate(discard);
      await expect(discard).toBeHidden();
      await activate(page.getByRole("button", { name: "巡检对象快照说明", exact: true }));
      const help = page.locator(".ant-popover").filter({ visible: true });
      await expect(help).toBeInViewport();
      await page.keyboard.press("Escape");
      if (mobile) {
        await activate(page.getByText("巡检对象与评估模块", { exact: true }));
        await expect(help).toBeHidden();
      }
      await openNavigationEntry(page, "系统设置", "房间管理");
      await activate(page.getByRole("button", { name: "新增饲养间", exact: true }));
      const dialog = page.getByRole("dialog", { name: "新增饲养间" });
      await expect(dialog).toBeInViewport();
      await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeInViewport();
      if (mobile) {
        const facility = dialog.getByRole("button", { name: "所属设施", exact: true });
        await activate(facility);
        const picker = await mobilePicker(page, "所属设施");
        await page.keyboard.press("Escape");
        await expect(picker).toBeHidden();
        await expect(facility).toBeFocused();
        await expect(dialog).toBeInViewport();
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    });
  });
}
