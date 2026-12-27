import { compatibilityCase } from "./compatibilityCases";
import { captureUiAudit } from "./uiAudit";
import { expect, openNavigationEntry, test } from "./fixtures";
import type { Page } from "@playwright/test";

async function login(page: Page, username: string, password: string) {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
}

async function openStandards(page: Page) {
  await openNavigationEntry(page, "动物管理", "巡检标准");
  await expect(page.locator(".inspection-standards-panel")).toBeVisible();
}

test(
  "admin edits the catalog, saves a draft and publishes a new version",
  compatibilityCase("inspection-catalog"),
  async ({ page }, testInfo) => {
    test.setTimeout(60000);
    await login(page, "admin", "admin123");
    await openStandards(page);
    await expect(page.locator(".inspection-standard-list")).toContainText("125 个巡检条目");

    await page.getByRole("button", { name: "编辑目录" }).click();
    await expect(page.locator(".inspection-editor-panel")).toBeVisible();
    const tree = page.getByRole("tree", { name: "巡检条目目录" });
    await expect(tree.getByRole("treeitem").first()).toBeVisible();
    await captureUiAudit(page, testInfo, "inspection-tree", tree);
    await tree.press("End");
    await expect(tree.getByText("幼仔分散", { exact: true })).toBeVisible();
    await tree.press("Home");
    await expect(tree.getByText("基础评估", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "新增条目", exact: true }).click();
    const add = page.getByRole("dialog", { name: "新增巡检条目", exact: true });
    // The tree is portalled outside the modal. Opening it during the zoom can
    // move the option between pointer down and pointer up in Firefox.
    await expect(add).toBeVisible();
    await expect(add).not.toHaveClass(/ant-zoom-(?:appear|enter)/);
    const category = add.getByRole("combobox", { name: "所属分类 / 子分类", exact: true });
    await category.fill("环境条件");
    const popup = page.locator(".ant-tree-select-dropdown:visible");
    await expect(popup).toBeVisible();
    await expect(popup).not.toHaveClass(/ant-slide-(?:up|down)-(?:appear|enter)/);
    await popup
      .locator(".ant-select-tree-title")
      .filter({ hasText: /^环境条件$/ })
      .click();
    await expect(category).toHaveAttribute("aria-expanded", "false");
    await add.getByRole("button", { name: "下一步", exact: true }).click();
    const newItem = page.getByRole("dialog", { name: /新增条目/ });
    await expect(newItem.getByLabel("条目编号", { exact: true })).toHaveValue(/^basic_01/);
    await newItem.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("textbox", { name: "查找目录条目" }).fill("呼吸急促");
    const treeNode = page
      .locator(".inspection-editor-tree .ant-tree-treenode:visible")
      .getByText(/^呼吸急促/)
      .first();
    await treeNode.click();
    await expect(page.locator(".inspection-node-drawer")).toBeVisible();
    const nameInput = page.locator(".inspection-node-drawer #name");
    const nodeName = `呼吸急促（E2E 发布 ${Date.now()}）`;
    await nameInput.fill(nodeName);
    await captureUiAudit(page, testInfo, "inspection-node", page.getByRole("dialog"));
    await expect(nameInput).toHaveValue(nodeName);
    await page.getByRole("button", { name: /保存修改/ }).click();
    await expect(page.locator(".inspection-editor-tree .inspection-tree-change:visible")).toHaveCount(1);

    await page
      .getByRole("group", { name: "巡检目录编辑操作", exact: true })
      .getByRole("button", { name: "保存草稿", exact: true })
      .click();
    await expect(
      page.getByRole("group", { name: "巡检目录编辑操作", exact: true }).getByText("草稿已保存", { exact: true }),
    ).toHaveText("草稿已保存");

    await page
      .getByRole("group", { name: "巡检目录编辑操作", exact: true })
      .getByRole("button", { name: "返回", exact: true })
      .click();
    await expect(page.locator(".inspection-draft-banner")).toBeVisible();
    await page.getByRole("button", { name: "继续编辑" }).click();
    await expect(page.locator(".inspection-editor-panel")).toBeVisible();

    await page
      .getByRole("group", { name: "巡检目录编辑操作", exact: true })
      .getByRole("button", { name: "发布", exact: true })
      .click();
    await expect(page.locator(".inspection-publish-modal")).toBeVisible();
    await expect(page.locator(".inspection-publish-diff-item")).toHaveCount(1);
    await captureUiAudit(page, testInfo, "inspection-publish", page.getByRole("dialog"));
    await page.setViewportSize({ width: 844, height: 390 });
    const confirmPublish = page.getByRole("button", { name: "确认发布", exact: true });
    await confirmPublish.scrollIntoViewIfNeeded();
    await expect(confirmPublish).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("inspection-publish-scrolled-844.png"), animations: "disabled" });
    await confirmPublish.click();
    await expect(page.locator(".inspection-standards-panel")).toBeVisible();
    await expect(page.locator(".inspection-catalog-summary")).toContainText("manual-");
    await expect(page.locator(".inspection-draft-banner")).toHaveCount(0);
    await expect(page.locator(".inspection-standard-list")).toContainText("125 个巡检条目");
  },
);

test("room administrator only sees the read-only standards page", async ({ page }) => {
  await login(page, "admin", "admin123");
  const username = `e2e_room_${Date.now()}`;
  const createResponse = await page.request.post("/api/users", {
    data: { username, displayName: "E2E 巡检房管", password: "e2e-password", role: "room_admin", roomIds: [] },
  });
  expect(createResponse.ok()).toBeTruthy();
  const created = (await createResponse.json()) as { user: { id: string } };

  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await login(page, username, "e2e-password");
  await openStandards(page);
  await expect(page.getByRole("button", { name: "编辑目录" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "版本历史" })).toHaveCount(0);

  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await login(page, "admin", "admin123");
  const deleteResponse = await page.request.delete(`/api/users/${created.user.id}`);
  expect(deleteResponse.ok()).toBeTruthy();
});

test("admin can review the version history", async ({ page }, testInfo) => {
  test.setTimeout(60000);
  await login(page, "admin", "admin123");
  await openStandards(page);
  let versionsFailed = true;
  let versionReads = 0;
  await page.route("**/api/animal-inspection-catalog/versions", (route) => {
    versionReads += 1;
    return versionsFailed ? route.fulfill({ status: 503, json: { error: "测试版本历史暂不可用" } }) : route.fallback();
  });
  await page.getByRole("button", { name: "版本历史", exact: true }).click();
  const history = page.getByRole("dialog", { name: "目录版本历史", exact: true });
  await expect(page.locator(".inspection-version-modal")).toBeVisible();
  const initialFailure = history.getByRole("alert").filter({ hasText: "版本历史加载失败" });
  await expect(initialFailure).toContainText("测试版本历史暂不可用");
  await expect(history.getByText("暂无版本记录", { exact: true })).toHaveCount(0);
  expect(versionReads).toBe(2); // Keep the existing automatic retry before showing failure.
  await page.screenshot({ path: testInfo.outputPath("inspection-versions-error.png"), animations: "disabled" });
  versionsFailed = false;
  await initialFailure.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.locator(".inspection-version-row").first()).toContainText("当前生效");
  expect(versionReads).toBe(3);
  await expect(page.locator(".inspection-version-row").first()).toContainText("233 条巡检内容");
  await captureUiAudit(page, testInfo, "inspection-versions", page.getByRole("dialog"));
  const rowCount = await page.locator(".inspection-version-row").count();
  expect(rowCount).toBeGreaterThanOrEqual(2);
  const currentRow = await page.locator(".inspection-version-row").first().elementHandle();
  versionsFailed = true;
  await page.clock.setFixedTime(new Date(Date.now() + 60_000));
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const refreshFailure = history.getByRole("alert").filter({ hasText: "版本历史更新失败" });
  await expect(refreshFailure).toContainText("暂显示上次结果");
  await expect(page.locator(".inspection-version-row")).toHaveCount(rowCount);
  expect(await currentRow!.evaluate((node) => node.isConnected)).toBe(true);
  const readsAfterFailure = versionReads;
  versionsFailed = false;
  await refreshFailure.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(refreshFailure).toHaveCount(0);
  expect(versionReads).toBe(readsAfterFailure + 1);
  const historyRow = page.locator(".inspection-version-row").filter({ hasNotText: "当前生效" }).first();
  await historyRow.getByRole("button", { name: /回滚/ }).click();
  await page.getByRole("button", { name: "确认回滚", exact: true }).click();
  await expect(page.locator(".inspection-standards-panel")).toBeVisible();
  await expect(page.locator(".inspection-catalog-summary")).toContainText("manual-");
  await expect(page.locator(".inspection-version-modal")).toBeHidden();
});
