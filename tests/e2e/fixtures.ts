import { expect, test as base, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { APP_VERSION } from "../../src/react/version";
import { SETTINGS_NAVIGATION_GROUPS } from "../../src/react/features/shell/workspaceNavigation";
import { isFirefoxScrollAdvisory, type BrowserConsoleRecord } from "../../src/test/browserConsoleDiagnostic";

export { expect };

const announcementRoute = "**/api/release-announcements**";
const restoredSessionRoute = "**/api/auth/me?include=workspace&includeAnnouncements=1";

export async function useRealReleaseAnnouncements(page: Page) {
  await page.unroute(announcementRoute);
  await page.unroute(restoredSessionRoute);
}

export async function mockReleaseAnnouncements(page: Page, acknowledgedVersions: string[] = [APP_VERSION]) {
  await page.route(announcementRoute, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const version = route.request().url().split("/").at(-1) || "";
    await route.fulfill({
      json: { version, acknowledged: acknowledgedVersions.includes(version), acknowledgedVersions },
    });
  });
  await page.route(restoredSessionRoute, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const session = await response.json();
    if (session.releaseAnnouncements) session.releaseAnnouncements = { acknowledgedVersions };
    await route.fulfill({ response, json: session });
  });
}

export const test = base.extend({
  page: async ({ page, browserName }, runPage, testInfo) => {
    const runtimeErrors: string[] = [];
    const browserDiagnostics: BrowserConsoleRecord[] = [];
    const baseUrl = testInfo.project.use.baseURL;
    const appUrl = baseUrl ? new URL("/app", baseUrl).href : "";
    await mockReleaseAnnouncements(page);
    page.on("console", (message) => {
      if (message.type() !== "error" && message.type() !== "warning") return;
      const text = message.text();
      if (text.startsWith("Failed to load resource: the server responded with a status of")) return;
      const record = { type: message.type(), text, location: message.location() };
      if (isFirefoxScrollAdvisory(record, browserName, appUrl)) {
        browserDiagnostics.push(record);
        return;
      }
      runtimeErrors.push(`console ${message.type()}: ${text}`);
    });
    page.on("pageerror", (error) => runtimeErrors.push(`pageerror: ${error.message}`));

    await runPage(page);

    if (browserDiagnostics.length) {
      await testInfo.attach("native-browser-performance-diagnostics", {
        body: JSON.stringify(browserDiagnostics, null, 2),
        contentType: "application/json",
      });
    }
    expect(runtimeErrors, runtimeErrors.join("\n")).toEqual([]);
  },
});

export async function ensureTestInfrastructure(page: Page) {
  await seedTestInfrastructure(page.request);
  await page.reload();
}

/** Arrange rooms before the first workspace read in tests of signed-in business flows. */
export async function openAdminWorkspaceWithRooms(page: Page) {
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  await seedTestInfrastructure(page.request);
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
}

export async function seedTestInfrastructure(request: APIRequestContext) {
  // Every create is idempotent at the API boundary. Running the full sequence
  // avoids observing another worker's partially-created room hierarchy.
  await request.post("/api/rooms", {
    data: {
      item: {
        id: "room-e2e-8014",
        name: "8014",
        area: "E2E",
        roomManager: "E2E 房间管理员",
        facility: "zhujiang",
        defaultSpecies: "mouse",
        defaultBillingItem: "mouse_standard",
        defaultCustomerType: "internal",
        defaultAnimalCount: 1,
      },
    },
  });
  await request.post("/api/racks", {
    data: {
      item: { id: "rack-e2e-8014-1", roomId: "room-e2e-8014", name: "8014 01 号笼架", index: 1, rows: 1, cols: 2 },
    },
  });
  for (const [id, col] of [
    ["slot-e2e-8014-a01", 1],
    ["slot-e2e-8014-a02", 2],
  ] as const) {
    await request.post("/api/cage-slots", {
      data: { item: { id, rackId: "rack-e2e-8014-1", row: 1, col, status: "empty" } },
    });
  }
}

export async function openSettingsView(page: Page, name: string) {
  const group = SETTINGS_NAVIGATION_GROUPS.find(({ items }) => items.some(({ label }) => label === name));
  if (!group) throw new Error(`未知的系统设置页面 ${name}`);
  const navigation = await openSettingsNavigation(page);
  if (await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches)) {
    const toggle = navigation.getByRole("button", { name: group.label, exact: true });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await navigation.getByRole("button", { name, exact: true }).click();
    return;
  }
  await expandDesktopNavigationGroup(page, navigation.getByRole("menuitem", { name: group.label, exact: true }));
  await navigation.getByRole("menuitem", { name: new RegExp(`${escapeRegExp(name)}$`) }).click();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function openIntakeEntry(page: Page) {
  await openNavigationEntry(page, "笼卡管理", "预约消息识别");
}

export async function chooseCageRoom(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? 768) < 768) {
    await page.getByRole("button", { name: "房间", exact: true }).click();
    await page.getByRole("dialog", { name: "房间", exact: true }).getByRole("button", { name, exact: true }).click();
    return;
  }
  await page.getByRole("combobox", { name: "房间", exact: true }).click();
  await page.locator(".ant-select-dropdown").filter({ visible: true }).getByText(name, { exact: true }).click();
}

export async function openQuantityEntry(page: Page) {
  await openNavigationEntry(page, "饲养费管理", "录入数量统计表");
}

export function quantityPaperPhoto(name: string) {
  return {
    name,
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAABQAAAAoCAIAAABxU02MAAAAJElEQVR4nO3LMQEAAAgDILV/59nBV/jpJHU15ynLsizLsvw+L/3pA02VPl1RAAAAAElFTkSuQmCC",
      "base64",
    ),
  };
}

export async function selectQuantityPaperAttachment(page: Page) {
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "点击或拖拽上传纸质数量统计表", exact: true }).click(),
  ]);
  await picker.setFiles(quantityPaperPhoto("纸质数量统计表.png"));
}

export async function openSavedQuantitySheets(page: Page) {
  await openNavigationEntry(page, "饲养费管理", "已保存数量统计表");
}

/** Select from Ant's virtual list using its keyboard contract instead of a recycled option node. */
export async function selectAntOptionByKeyboard(page: Page, combobox: Locator, downCount = 1) {
  await combobox.click();
  for (let index = 0; index < downCount; index += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
}

export async function openWorkflowCenter(page: Page) {
  await openNavigationEntry(page, "结算管理", "单据跟踪");
}

export async function uploadWorkflowSettlementScan(dialog: Locator) {
  const scans = dialog.getByRole("group", { name: /结算单扫描件$/ });
  await scans.locator('input[type="file"]').setInputFiles({
    name: "settlement-scan.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7xUAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  const saved = scans.getByRole("link", { name: /\.pdf$/i });
  await expect(saved).toBeVisible();
  await expect(saved).toHaveAttribute("href", /^\/api\/billing-workflows\/attachments\/.+/);
  const notice = dialog.page().locator(".ant-notification-notice-success").filter({ hasText: "结算单扫描件已上传" });
  await notice.getByRole("button", { name: "关闭通知", exact: true }).click();
}

export async function openBillingNavigation(page: Page) {
  if (!(await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches)))
    await openSettlementNavigation(page);
  return openNavigationGroup(page, "饲养费管理", "#nav-billing");
}

export async function openSettlementNavigation(page: Page) {
  return openNavigationGroup(page, "结算管理", "");
}

export async function openSettingsNavigation(page: Page) {
  return openNavigationGroup(page, "系统设置", "#nav-settings");
}

async function openNavigationGroup(page: Page, label: string, desktopSelector: string): Promise<Locator> {
  void desktopSelector;
  const desktopGroup = page.getByRole("menuitem", { name: new RegExp(escapeRegExp(label)) }).first();
  const useMobileNavigation = await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches);
  if (useMobileNavigation) {
    await page.getByRole("tab", { name: "更多" }).click();
    const navigation = page.locator(".ant-mobile-navigation-sheet");
    await expect(navigation).toBeVisible();
    return navigation;
  }
  await expandDesktopNavigationGroup(page, desktopGroup);
  return page.locator(".ant-main-menu");
}

async function expandDesktopNavigationGroup(page: Page, group: Locator) {
  if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();
  const submenuId = await group.getAttribute("aria-controls");
  if (submenuId) {
    await expect(group).toHaveAttribute("aria-expanded", "true");
    const submenu = page.locator(`[id="${submenuId}"]`);
    await expect(submenu).toBeVisible();
    await expect(submenu).not.toHaveClass(/ant-motion-collapse-(?:enter|appear)(?:\s|-|$)/);
  }
}

export async function openNavigationEntry(page: Page, group: string, label: string) {
  if (group === "系统设置") return openSettingsView(page, label);
  const useMobileNavigation = await page.evaluate(() => window.matchMedia("(max-width: 767px)").matches);
  if (useMobileNavigation) {
    if (group === "动物管理") {
      await page.getByRole("tab", { name: "动物", exact: true }).click();
      return;
    }
    await page.getByRole("tab", { name: "更多" }).click();
    await page.locator(".ant-mobile-navigation-sheet").getByText(label, { exact: true }).click();
    return;
  }
  const menu = await openNavigationGroup(page, group, "");
  await menu.getByRole("menuitem", { name: new RegExp(escapeRegExp(label)) }).click();
}
