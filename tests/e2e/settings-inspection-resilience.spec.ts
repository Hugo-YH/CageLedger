import { compatibilityCase } from "./compatibilityCases";
import { openAuthenticatedAuditPage } from "./auditSession";
import { writeFile } from "node:fs/promises";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { expect, openAdminWorkspaceWithRooms, openNavigationEntry, openSettingsView, test } from "./fixtures";
import { captureUiAudit } from "./uiAudit";

async function login(page: Page) {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
}

test("inspection list refresh feedback stays in the toolbar without a blank grid row", async ({ page }, testInfo) => {
  await login(page);
  for (const [navigation, toolbarName] of [
    ["巡检记录", "巡检记录操作"],
    ["异常处置", "异常处置筛选"],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openNavigationEntry(page, "动物管理", navigation);
    const toolbar = page.getByRole("group", { name: toolbarName, exact: true });
    const panel = page.locator(".inspection-list-panel");
    await expect(toolbar).toBeVisible();
    await expect(panel).toBeVisible();
    const geometry = await panel.evaluate((element) => {
      const workspace = element.closest("[data-feature='animal-management']");
      const toolbarElement =
        workspace?.querySelector<HTMLElement>("[data-ui='workspace-toolbar']") ||
        workspace?.querySelector<HTMLElement>(".app-command-bar-filters");
      const filters = workspace?.querySelector<HTMLElement>(".app-command-bar-filters");
      const refresh = workspace?.querySelector<HTMLElement>("[data-ui='list-refresh']");
      const toolbarRect = (filters || toolbarElement)?.getBoundingClientRect();
      const panelRect = element.getBoundingClientRect();
      return {
        gap: panelRect.top - (toolbarRect?.bottom || 0),
        refreshInToolbar: Boolean(refresh && (toolbarElement?.contains(refresh) || filters?.contains(refresh))),
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    expect(geometry.gap).toBeLessThanOrEqual(24);
    expect(geometry.refreshInToolbar).toBe(true);
    expect(geometry.pageOverflow).toBe(false);
    await testInfo.attach(`${navigation}-toolbar-geometry`, {
      body: JSON.stringify(geometry),
      contentType: "application/json",
    });
    const screenshot = testInfo.outputPath(`${navigation}-toolbar-layout.png`);
    await page.screenshot({ path: screenshot });
    await testInfo.attach(`${navigation}-toolbar-layout`, { path: screenshot, contentType: "image/png" });
  }
});

async function reconnectWithStaleData(page: Page) {
  await page.clock.setFixedTime(new Date(Date.now() + 60_000));
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

async function expectFindingLayout(dialog: Locator, width: number, height: number) {
  const mobile = width < 768;
  const owner = dialog.getByLabel("责任人", { exact: true });
  const fields = mobile
    ? owner
        .locator("xpath=ancestor::*[@data-ui='mobile-field'][1]")
        .or(dialog.getByLabel("复查日期", { exact: true }))
        .or(dialog.getByLabel("处置状态", { exact: true }))
    : owner.or(dialog.locator(".ant-picker")).or(dialog.locator(".ant-select"));
  const save = dialog.getByRole("button", { name: "保存处置", exact: true });
  // Read the footer and all three fields in one frame. On resize WebKit can
  // otherwise report the old input and the replacement picker together.
  await expect
    .poll(() =>
      fields.or(save).evaluateAll((elements) => {
        const controls = elements.filter((element) => element.closest(".inspection-action-form"));
        const button = elements.find((element) => element.closest(".ant-modal-footer"));
        const body = button?.closest('[role="dialog"]')?.querySelector(".ant-modal-body");
        if (!button || !body) return null;
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {
          viewport: [innerWidth, innerHeight],
          inView: rect.top >= 0 && rect.bottom <= innerHeight && button.contains(hit),
          overflow: getComputedStyle(body).overflowY,
          heights: controls.map((el) => parseFloat(getComputedStyle(el).height)).sort((a, b) => a - b),
          triggers: controls.filter((el) => el.matches('[data-ui="mobile-field-trigger"]')).length,
        };
      }),
    )
    .toEqual({
      viewport: [width, height],
      inView: true,
      overflow: "auto",
      heights: (mobile ? [40, 44, 44] : [32, 32, 32]).map((value) => expect.closeTo(value, 1)),
      triggers: mobile ? 2 : 0,
    });
}

async function captureFormEvidence(
  page: Page,
  testInfo: TestInfo,
  name: string,
  target: Locator,
  checkLayout?: (target: Locator, width: number, height: number) => Promise<void>,
) {
  await captureUiAudit(page, testInfo, name, target, async (width, height) => {
    await checkLayout?.(target, width, height);
    const styles = await target.evaluate((root) =>
      [
        root,
        ...root.querySelectorAll(".ant-form, .ant-form-item, .ant-space, .ant-alert, .inspection-action-fields"),
      ].map((element) => {
        const style = getComputedStyle(element);
        return {
          className: element.className,
          display: style.display,
          gridTemplateColumns: style.gridTemplateColumns,
          gap: style.gap,
          minWidth: style.minWidth,
          overflow: style.overflow,
          position: style.position,
          zIndex: style.zIndex,
        };
      }),
    );
    const path = testInfo.outputPath(`${name}-${width}-computed.json`);
    await writeFile(path, JSON.stringify(styles, null, 2));
    await testInfo.attach(`${name}-${width}-computed`, {
      path,
      contentType: "application/json",
    });
  });
}

test("account background refresh failure preserves an expanded editor and retries in place", async ({
  page,
}, testInfo) => {
  await login(page);
  const users = [
    {
      id: "resilient-user",
      username: "resilient",
      displayName: "待编辑账号",
      phone: "",
      role: "room_admin",
      roomIds: [],
      updatedAt: "1",
    },
  ];
  let refreshed = false;
  let pending: Route | undefined;
  await page.route("**/api/users", (route) => {
    if (!refreshed) return route.fulfill({ json: { users } });
    pending = route;
  });
  await openSettingsView(page, "工作人员管理");
  await page.getByRole("button", { name: /待编辑账号 resilient/ }).click();
  const editor = page.locator(".settings-user-editor");
  await editor.getByLabel("显示姓名", { exact: true }).fill("跨刷新保留的输入");
  refreshed = true;
  await reconnectWithStaleData(page);
  await expect.poll(() => Boolean(pending)).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: "正在更新" })).toBeVisible();
  await expect(editor.getByLabel("显示姓名", { exact: true })).toBeEnabled();
  await pending?.fulfill({ status: 409, json: { error: "账号更新暂不可用" } });
  const error = page.getByRole("alert").filter({ hasText: "账号信息更新失败" });
  await expect(error).toBeVisible();
  await expect(editor.getByLabel("显示姓名", { exact: true })).toHaveValue("跨刷新保留的输入");
  await captureFormEvidence(page, testInfo, "account-refresh-error", page.locator(".settings-workspace"));
  refreshed = false;
  await error.getByRole("button", { name: "重试" }).click();
  await expect(error).toBeHidden();
  await expect(editor.getByLabel("显示姓名", { exact: true })).toHaveValue("跨刷新保留的输入");
});

test("room background refresh failure keeps the open dialog and typed values", async ({ page }, testInfo) => {
  await openAdminWorkspaceWithRooms(page);
  await openSettingsView(page, "房间管理");
  await page.getByRole("button", { name: "新增饲养间", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^(新增|编辑)饲养间$/ });
  await dialog.getByLabel("饲养间名称", { exact: true }).fill("网络恢复期间保留的房间名称");
  let failed = true;
  await page.route("**/api/infrastructure/structure", (route) =>
    failed ? route.fulfill({ status: 409, json: { error: "设施更新暂不可用" } }) : route.continue(),
  );
  await reconnectWithStaleData(page);
  await expect(page.getByRole("alert").filter({ hasText: "基础设施更新失败" })).toBeAttached();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("饲养间名称", { exact: true })).toHaveValue("网络恢复期间保留的房间名称");
  await captureFormEvidence(page, testInfo, "room-refresh-error", dialog);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改并离开", exact: true }).click();
  await expect(dialog).toBeHidden();
  failed = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "基础设施更新失败" })).toBeHidden();
});

const finding = {
  id: "resilient-finding",
  inspectionId: "resilient-inspection",
  roomId: "room-e2e-8014",
  roomName: "8014",
  moduleCode: "basicAssessment",
  nodeCode: "A01",
  severity: 1,
  status: "pending",
  locationHint: "测试笼位与需要换行的详细定位信息",
  actionNote: "",
  responsibleName: "",
  updatedAt: "2026-09-12T08:00:00Z",
  attachments: [],
  events: [],
};

const findingActions = "**/api/animal-inspection-findings/resilient-finding/actions";
const findingConflict = { status: 409, json: { error: "处置保存冲突，请核对后重试" } };

async function submitFindingDraft(page: Page, refreshFailed = () => false) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/animal-inspection-findings?*", (route) =>
    refreshFailed()
      ? route.fulfill({ status: 409, json: { error: "巡检刷新暂不可用" } })
      : route.fulfill({ json: { items: [finding], page: { limit: 10, offset: 0, total: 1 } } }),
  );
  await openAuthenticatedAuditPage(page, { initialView: "animal-inspection-findings" });
  await page.getByRole("button", { name: "处置", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("实际措施", { exact: true }).fill("保留的处置草稿");
  await dialog.getByLabel("责任人", { exact: true }).fill("巡检人员");
  await dialog.getByLabel("关闭结论", { exact: true }).fill("复查记录仍需核对");
  await dialog.getByRole("button", { name: "保存处置", exact: true }).click();
  return dialog;
}

test(
  "inspection save conflicts keep actions visible across viewport changes",
  compatibilityCase("inspection-action-layout"),
  async ({ page }, testInfo) => {
    await page.route(findingActions, (route) => route.fulfill(findingConflict));
    const dialog = await submitFindingDraft(page);
    await expect(dialog.getByRole("alert").filter({ hasText: "处置保存冲突" })).toHaveClass(/ant-alert-error/);
    await captureFormEvidence(page, testInfo, "finding-save-error", dialog, expectFindingLayout);
    await expect(dialog.getByLabel("实际措施", { exact: true })).toHaveValue("保留的处置草稿");
    await expect(dialog.getByLabel("责任人", { exact: true })).toHaveValue("巡检人员");
    await expect(dialog.getByLabel("关闭结论", { exact: true })).toHaveValue("复查记录仍需核对");
    await expect(dialog.getByRole("button", { name: "保存处置", exact: true })).toBeEnabled();
  },
);

test(
  "finding actions serialize requests, keep failed input and announce successful retry",
  compatibilityCase("inspection-action-retry"),
  async ({ page }) => {
    let refreshFailed = false;
    let actionRoute: Route | undefined;
    let resolveRoute: Route | undefined;
    let saves = 0;
    let closes = 0;
    await page.route(findingActions, (route) => {
      saves += 1;
      actionRoute = route;
    });
    await page.route("**/api/animal-inspection-findings/resilient-finding/resolve", (route) => {
      closes += 1;
      resolveRoute = route;
    });
    const dialog = await submitFindingDraft(page, () => refreshFailed);
    await expect.poll(() => saves).toBe(1);
    await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "确认关闭", exact: true })).toBeDisabled();
    await expect(dialog.getByLabel("实际措施", { exact: true })).toBeDisabled();
    await expect(dialog.getByLabel("复查日期", { exact: true })).toBeDisabled();
    expect(closes).toBe(0);
    await actionRoute?.fulfill(findingConflict);
    await expect(dialog.getByRole("alert").filter({ hasText: "处置保存冲突" })).toHaveClass(/ant-alert-error/);
    await expect(dialog.getByLabel("实际措施", { exact: true })).toHaveValue("保留的处置草稿");
    // WebKit rounds fractional font metrics to 1/64px; retain the 32px contract
    // without requiring identical CSS serialization across engines.
    await expect
      .poll(() =>
        dialog.getByLabel("责任人", { exact: true }).evaluate((el) => parseFloat(getComputedStyle(el).height)),
      )
      .toBeCloseTo(32, 1);
    await expect(dialog.getByLabel("实际措施", { exact: true })).toBeEnabled();
    refreshFailed = true;
    await dialog.getByRole("button", { name: "保存处置", exact: true }).click();
    await expect.poll(() => saves).toBe(2);
    await actionRoute?.fulfill({ json: { item: finding } });
    await expect(page.getByRole("status").filter({ hasText: "处置记录已保存" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "巡检信息更新失败" })).toBeAttached();
    await expect(dialog.getByLabel("关闭结论", { exact: true })).toHaveValue("复查记录仍需核对");
    await dialog.getByRole("button", { name: "确认关闭", exact: true }).press("Enter");
    await expect.poll(() => closes).toBe(1);
    await expect(dialog.getByRole("button", { name: "保存处置", exact: true })).toBeDisabled();
    await resolveRoute?.fulfill({ status: 409, json: { error: "关闭暂未成功，请重试" } });
    await expect(dialog.getByRole("alert").filter({ hasText: "关闭暂未成功" })).toHaveClass(/ant-alert-error/);
    await dialog.getByRole("button", { name: "取消", exact: true }).press("Enter");
    refreshFailed = false;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "巡检信息更新失败" })).toBeHidden();
  },
);

test(
  "inspection detail shows loading before an actual error and supports retry",
  compatibilityCase("inspection-detail-retry"),
  async ({ page }) => {
    await login(page);
    await page.route("**/api/animal-inspections?*", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "resilient-inspection",
              roomName: "8014",
              moduleCodes: ["basicAssessment"],
              status: "submitted",
              createdByName: "巡检人员",
              updatedAt: "2026-09-12T08:00:00Z",
            },
          ],
          page: { limit: 10, offset: 0, total: 1 },
          filterOptions: { rooms: ["8014"] },
        },
      }),
    );
    let detailRoute: Route | undefined;
    await page.route("**/api/animal-inspections/resilient-inspection?view=display", (route) => {
      detailRoute = route;
    });
    await openNavigationEntry(page, "动物管理", "巡检记录");
    await page.getByRole("button", { name: "详情", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("status")).toBeVisible();
    await expect(dialog.getByText("巡检记录详情加载失败", { exact: true })).toBeHidden();
    await expect.poll(() => Boolean(detailRoute)).toBe(true);
    await detailRoute?.fulfill({ status: 409, json: { error: "详情暂不可用" } });
    await expect(dialog.getByText("巡检记录详情加载失败", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "重试", exact: true }).click();
    await expect(dialog.getByRole("status")).toBeVisible();
    await expect(dialog.getByText("巡检记录详情加载失败", { exact: true })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  },
);
