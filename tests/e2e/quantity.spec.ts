import { compatibilityCase } from "./compatibilityCases";
import type { Page } from "@playwright/test";
import { authenticateAuditAdmin, openAuditWorkspace } from "./auditSession";
import { captureUiAudit } from "./uiAudit";
import {
  ensureTestInfrastructure,
  expect,
  seedTestInfrastructure,
  openQuantityEntry,
  openSavedQuantitySheets,
  quantityPaperPhoto,
  test,
} from "./fixtures";

const bulkSheetIds = Array.from({ length: 7 }, (_, index) => `sheet-e2e-quantity-bulk-${index + 1}`);

test("quantity preview keeps purchase and sampling on the same saved date", async ({ page }) => {
  const id = "quantity-preview-same-day";
  const iacuc = "E2E-SAME-DAY";
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);
  const response = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id,
        iacuc,
        month: "2026-11",
        roomId: "room-e2e-8014",
        pi: "同日变动测试",
        billingUnit: "animal_day",
        animalDetailEnabled: true,
        rows: [
          { id: `${id}-1`, date: "2026-11-01", animalCount: 2 },
          { id: `${id}-2`, date: "2026-11-03", removedCount: 2, removedType: "取材" },
          { id: `${id}-3`, date: "2026-11-03", addedCount: 3, addedType: "购入" },
          { id: `${id}-4`, date: "2026-11-17", removedCount: 1, removedType: "取材" },
          { id: `${id}-5`, date: "2026-11-18", addedCount: 3, addedType: "购入" },
        ],
      },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  try {
    await openSavedQuantitySheets(page);
    const saved = page.getByRole("row").filter({ has: page.getByText(iacuc, { exact: true }) });
    await saved.getByRole("button", { name: "预览", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `2026-11 · ${iacuc}` });
    const calendar = dialog.getByRole("table");
    await expect(calendar).toHaveCount(1);
    await expect(calendar.getByRole("cell", { name: "2026.11.3", exact: true })).toHaveCount(1);
    const thirdDay = calendar
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "2026.11.3", exact: true }) });
    await expect(thirdDay.getByRole("cell").nth(1)).toHaveText("3（购）");
    await expect(thirdDay.getByRole("cell").nth(2)).toHaveText("2（取）");
    await expect(thirdDay.getByRole("cell").nth(3)).toHaveText("3");
    await expect(thirdDay.getByRole("cell").nth(4)).toBeEmpty();
    const lastDay = calendar
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "2026.11.30", exact: true }) });
    await expect(lastDay.getByRole("cell").nth(9)).toHaveText("5");
  } finally {
    await page.request.delete(`/api/quantity-sheets/${id}`);
  }
});

test("a new quantity sheet brings in an editable count from the previous month", async ({ page }) => {
  const iacuc = "E2E-OPENING-BALANCE";
  const roomId = "room-e2e-8014";
  const sourceId = "quantity-opening-balance-source";
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2027-01-15T12:00:00Z"));
  await page.goto("/app");
  await ensureTestInfrastructure(page);
  const source = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id: sourceId,
        month: "2026-11",
        roomId,
        roomName: "8014",
        iacuc,
        pi: "期初测试负责人",
        billingUnit: "cage_day",
        rows: [
          { date: "2026-11-01", cageCount: 5 },
          { date: "2026-11-30", cageCount: 8 },
        ],
      },
    },
  });
  expect(source.status(), await source.text()).toBe(201);
  let currentId: string | undefined;
  try {
    await openQuantityEntry(page);
    await expect(page.getByRole("button", { name: "月份", exact: true })).toHaveText("2026-12");
    // Use the desktop year switch, then verify the same opening on the mobile form.
    await page.setViewportSize({ width: 1180, height: 900 });
    const month = page.getByRole("textbox", { name: "月份", exact: true });
    await expect(month).toHaveValue("2026-12");
    await month.click();
    const monthPicker = page.locator(".ant-picker-dropdown:visible");
    await monthPicker.getByRole("button", { name: /^下一年/ }).click();
    await monthPicker.locator('[title="2027-01"]').click();
    await expect(month).toHaveValue("2027-01");
    await month.click();
    await monthPicker.getByRole("button", { name: /^上一年/ }).click();
    await monthPicker.locator('[title="2026-12"]').click();
    await page.getByRole("combobox", { name: "房间号", exact: true }).click();
    await page.locator(".ant-select-dropdown:visible").getByText("8014", { exact: true }).click();
    await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill(iacuc);
    await expect(page.getByRole("textbox", { name: "第 1 行日期", exact: true })).toHaveValue("2026-12-01");
    const cages = page.getByLabel("第 1 行结余笼数", { exact: true });
    await expect(cages).toHaveValue("8");
    await expect(page.getByLabel("第 1 行结余总数", { exact: true })).toHaveValue("");
    await expect(page.getByText("已带入上月结余（登记至 2026-11-30）", { exact: true })).toBeVisible();
    const currentList = new URLSearchParams({ month: "2026-12", iacuc, roomId });
    const draftCheck = await page.request.get(`/api/quantity-sheets?${currentList}`);
    expect((await draftCheck.json()).page.total).toBe(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "第 1 行日期", exact: true })).toHaveText("2026-12-01");
    await expect(cages).toHaveValue("8");
    await cages.fill("9");
    await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("期初测试负责人");
    await expect(page.getByRole("group", { name: "纸质数量统计表（选填）" })).toBeVisible();
    await page.getByRole("button", { name: "保存统计表", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
    const [response] = await Promise.all([
      page.waitForResponse(
        (result) => result.url().endsWith("/api/quantity-sheets") && result.request().method() === "POST",
      ),
      dialog.getByRole("button", { name: "确认保存", exact: true }).click(),
    ]);
    expect(response.status()).toBe(201);
    const { item } = await response.json();
    currentId = item.id;
    expect(item.paperAttachment).toBeNull();
    expect(item.rows[0]).toMatchObject({ date: "2026-12-01", cageCount: 9, animalCount: null });
    const prior = await (await page.request.get(`/api/quantity-sheets/${sourceId}`)).json();
    expect(prior.item.rows.at(-1).cageCount).toBe(8);
  } finally {
    if (currentId) await page.request.delete(`/api/quantity-sheets/${currentId}`);
    await page.request.delete(`/api/quantity-sheets/${sourceId}`);
  }
});

test("a cage-only save keeps the opening animals for later editing without recording them", async ({ page }) => {
  const iacuc = "Z2026882";
  const sourceId = "quantity-opening-hidden-source";
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  await seedTestInfrastructure(page.request);
  const source = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id: sourceId,
        month: "2026-11",
        roomId: "room-e2e-8014",
        iacuc,
        pi: "期初测试负责人",
        animalDetailEnabled: true,
        rows: [{ date: "2026-11-30", cageCount: 8, animalCount: 35 }],
      },
    },
  });
  expect(source.status(), await source.text()).toBe(201);
  let currentId = "";
  try {
    await page.goto("/app");
    await openQuantityEntry(page);
    await page.getByRole("combobox", { name: "房间号", exact: true }).click();
    await page.locator(".ant-select-dropdown:visible").getByText("8014", { exact: true }).click();
    await page.getByRole("switch", { name: "动物数量", exact: true }).setChecked(false);
    await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill(iacuc);
    await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("期初测试负责人");
    const animals = page.getByLabel("第 1 行结余总数", { exact: true });
    const cages = page.getByLabel("第 1 行结余笼数", { exact: true });
    await expect(animals).toHaveCount(0);
    await expect(cages).toHaveValue("8");
    await cages.fill("9");
    await page.getByRole("button", { name: "保存统计表", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/quantity-sheets") && r.request().method() === "POST"),
      confirm.getByRole("button", { name: "确认保存", exact: true }).click(),
    ]);
    expect(created.status(), await created.text()).toBe(201);
    const { item } = await created.json();
    currentId = item.id;
    expect(item.animalDetailEnabled).toBe(false);
    expect(item.rows[0]).toMatchObject({ animalCount: null, cageCount: 9 });
    expect(item.openingAnimalReference).toEqual({ animalCount: 35, date: "2026-11-30" });
    await expect(confirm).toHaveCount(0);
    const notice = page.getByRole("status").filter({ hasText: "数量统计表已保存" });
    await notice.getByRole("button", { name: "关闭通知", exact: true }).click();

    await openSavedQuantitySheets(page);
    const saved = page.getByRole("row").filter({ hasText: iacuc }).filter({ hasText: "2026-12" });
    await saved.getByRole("button", { name: "编辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑数量统计表", exact: true });
    const toggle = editor.getByRole("switch", { name: "动物数量", exact: true });
    await expect(toggle).not.toBeChecked();
    await expect(animals).toHaveCount(0);
    await toggle.click();
    await expect(animals).toHaveValue("35");
    await expect(cages).toHaveValue("9");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(animals).toHaveValue("35");
    await editor.getByRole("button", { name: "保存统计表", exact: true }).click();
    const [updated] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/quantity-sheets/" + currentId) && r.request().method() === "PUT",
      ),
      confirm.getByRole("button", { name: "确认保存", exact: true }).click(),
    ]);
    expect(updated.status(), await updated.text()).toBe(200);
    const result = (await updated.json()).item;
    expect(result.animalDetailEnabled).toBe(true);
    expect(result.rows[0]).toMatchObject({ animalCount: 35, cageCount: 9 });
    expect(result.openingAnimalReference).toBeUndefined();
  } finally {
    if (currentId) await page.request.delete(`/api/quantity-sheets/${currentId}`);
    await page.request.delete(`/api/quantity-sheets/${sourceId}`);
  }
});

test("a new quantity sheet keeps its cell values when changing month and saves the new date once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2026-11-16T12:00:00Z"));
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);
  await openQuantityEntry(page);

  const firstDate = page.getByRole("button", { name: "第 1 行日期", exact: true });
  const cageCount = page.getByLabel("第 1 行结余笼数", { exact: true });
  await expect(firstDate).toHaveText("2026-11-01");
  await cageCount.fill("6");
  await page.getByRole("button", { name: "月份", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "月份", exact: true });
  await picker.getByRole("button", { name: "选择上一项：10 月", exact: true }).press("Enter");
  await expect(picker.getByRole("button", { name: "当前选择的是：10 月", exact: true })).toBeAttached();
  await picker.getByRole("button", { name: "确定", exact: true }).press("Enter");
  await expect(firstDate).toHaveText("2026-10-01");
  await expect(cageCount).toHaveValue("6");
  await page.getByRole("button", { name: "房间号", exact: true }).click();
  await page.getByRole("dialog", { name: "房间号", exact: true }).getByText("确定", { exact: true }).click();
  const iacuc = "E2E-NEW-MONTH-SAVE";
  await page.getByLabel("IACUC 编号", { exact: true }).fill(iacuc);
  await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("E2E 月份切换负责人");
  await page
    .getByRole("group", { name: "纸质数量统计表（选填）" })
    .locator('input[type="file"]')
    .setInputFiles(quantityPaperPhoto("首页.png"));
  await page.getByRole("button", { name: "保存统计表", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
  const [response] = await Promise.all([
    page.waitForResponse(
      (result) => result.url().endsWith("/api/quantity-sheets") && result.request().method() === "POST",
    ),
    dialog.getByRole("button", { name: "确认保存", exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const { item } = await response.json();
  try {
    await expect(page.getByRole("status", { name: "上次成功保存的数量统计表" })).toContainText(iacuc);
    await page.reload();
    const params = new URLSearchParams({ columnFilters: JSON.stringify({ iacuc: [iacuc] }) });
    const list = await page.request.get(`/api/quantity-sheets?${params}`);
    expect((await list.json()).items.map((sheet: { id: string }) => sheet.id)).toEqual([item.id]);
    const detail = await page.request.get(`/api/quantity-sheets/${item.id}`);
    expect((await detail.json()).item).toMatchObject({
      month: "2026-10",
      rows: [{ date: "2026-10-01", cageCount: 6 }],
    });
  } finally {
    await page.request.delete(`/api/quantity-sheets/${item.id}`);
  }
});

test(
  "saved quantity filters remain clickable while the list refreshes",
  compatibilityCase("quantity-refresh"),
  async ({ page }) => {
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await openSavedQuantitySheets(page);
    await expect(page.getByRole("heading", { level: 2, name: "已保存数量统计表", exact: true })).toBeVisible();

    let releaseRefresh: (() => void) | undefined;
    const refreshBlocked = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let requestBlocked: (() => void) | undefined;
    const requestStarted = new Promise<void>((resolve) => {
      requestBlocked = resolve;
    });
    await page.route("**/api/quantity-sheets?**", async (route) => {
      requestBlocked?.();
      await refreshBlocked;
      await route.continue();
    });

    await page.getByRole("button", { name: "月份，点击切换排序" }).click();
    await requestStarted;
    await expect(
      page.getByRole("region", { name: "已保存数量统计表", exact: true }).and(page.locator('[data-ui="data-table"]')),
    ).toHaveAttribute("aria-busy", "true");
    await page.getByRole("button", { name: "筛选IACUC" }).click();
    await expect(page.getByPlaceholder("搜索当前列")).toBeVisible();

    releaseRefresh?.();
  },
);

test.afterEach(async ({ page }) => {
  for (const id of bulkSheetIds) await page.request.delete(`/api/quantity-sheets/${id}`);
});

async function prepareQuantityForm(page: Page) {
  await page.setViewportSize({ width: 1180, height: 900 });
  const iacucCandidates = [
    { iacuc: "Z2025063", project: "E2E IACUC 候选项目", pi: "E2E负责人" },
    { iacuc: "E2E-IACUC-001", project: "E2E 保存测试项目", pi: "E2E负责人" },
  ];
  await page.route("**/api/iacuc-index?*", (route) => {
    const query = new URL(route.request().url()).searchParams.get("q")?.toUpperCase() || "";
    const items = iacucCandidates.filter((item) => item.iacuc.includes(query));
    return route.fulfill({ json: { items, count: items.length } });
  });
  await authenticateAuditAdmin(page);
  await seedTestInfrastructure(page.request);
}

async function selectQuantityRoom(page: Page) {
  const room = page.getByRole("combobox", { name: "房间号", exact: true });
  await room.click();
  await page.locator(".ant-select-dropdown").getByText("8014", { exact: true }).click();
  return room;
}

test(
  "quantity field variants preserve keyboard order and values across themes and viewport changes",
  compatibilityCase("quantity-field-variants"),
  async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepareQuantityForm(page);
    await openAuditWorkspace(page, "billing-quantity-entry");
    const iacucInput = page.getByRole("combobox", { name: "IACUC 编号", exact: true });
    const project = page.getByRole("textbox", { name: "项目名称", exact: true });
    await iacucInput.fill("Z2025063");
    await iacucInput.press("Tab");
    await expect(project).toHaveValue("E2E IACUC 候选项目");
    const room = await selectQuantityRoom(page);
    const registrar = page.getByRole("textbox", { name: "登记人员", exact: true });
    const roomManager = page.getByRole("textbox", { name: "房间管理员", exact: true });
    await expect(registrar).toHaveValue("系统管理员");
    await expect(roomManager).toHaveValue("E2E 房间管理员");
    for (const field of [registrar, roomManager]) {
      await expect(field).toBeDisabled();
      await field.click({ force: true });
      await expect(field).not.toBeFocused();
    }
    await room.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator('label[for="quantity-sheet-month"] :focus')).toBeVisible();
    await room.focus();
    await page.keyboard.press("Tab");
    await expect(iacucInput).toBeFocused();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await registrar.hover();
      await expect(registrar).toHaveCSS("cursor", "not-allowed");
      await expect(iacucInput).toHaveCSS("border-left-style", "solid");
      await expect(project).toHaveCSS("border-left-style", "none");
      const readonlyBackground = await registrar.evaluate((input) => getComputedStyle(input).backgroundColor);
      const editableBackground = await iacucInput.evaluate((input) => getComputedStyle(input).backgroundColor);
      expect(readonlyBackground).not.toBe(editableBackground);
      await page.locator(".quantity-sheet-fields").screenshot({
        path: testInfo.outputPath(`quantity-field-variants-${colorScheme}.png`),
        animations: "disabled",
      });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("form", { name: "统计表基本信息" }).screenshot({
      path: testInfo.outputPath("readonly-fields-mobile.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1180, height: 900 });
    await expect(iacucInput).toHaveValue("Z2025063");
    await expect(project).toHaveValue("E2E IACUC 候选项目");
    await expect(registrar).toHaveValue("系统管理员");
    await expect(roomManager).toHaveValue("E2E 房间管理员");
  },
);

test(
  "save and delete a quantity sheet in the ephemeral database",
  compatibilityCase("quantity-write"),
  async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await prepareQuantityForm(page);
    const existingSheets = await page.request.get("/api/quantity-sheets?limit=100&offset=0");
    const existingPayload = (await existingSheets.json()) as { items: Array<{ id: string; iacuc: string }> };
    await Promise.all(
      existingPayload.items
        .filter((sheet) => sheet.iacuc === "E2E-IACUC-001")
        .map((sheet) => page.request.delete(`/api/quantity-sheets/${sheet.id}`)),
    );
    await openAuditWorkspace(page, "billing-quantity-entry");
    const savedMonth = await page.locator("#quantity-sheet-month").inputValue();
    expect(savedMonth).toMatch(/^\d{4}-\d{2}$/);
    const iacucInput = page.getByRole("combobox", { name: "IACUC 编号", exact: true });
    const project = page.getByRole("textbox", { name: "项目名称", exact: true });
    await expect(project).toHaveAttribute("placeholder", "待匹配");
    await expect(page.getByText("待匹配", { exact: true })).toHaveCount(0);
    await expect(project).toBeEditable();
    await expect(page.getByRole("textbox", { name: "房间管理员", exact: true })).toHaveAttribute(
      "placeholder",
      "请先选择房间",
    );
    await page.getByRole("button", { name: "保存统计表", exact: true }).press("Enter");
    await expect(page.getByRole("combobox", { name: "房间号", exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("combobox", { name: "房间号", exact: true })).toBeFocused();
    await page.locator(".quantity-field-group-basic").screenshot({
      path: testInfo.outputPath("quantity-field-errors.png"),
      animations: "disabled",
    });
    await iacucInput.fill("Z202506");
    await expect(page.locator('#quantity-iacuc-options option[value="Z2025063"]')).toHaveCount(1);
    await iacucInput.fill("Z2025063");
    await iacucInput.press("Tab");
    await expect(project).toHaveValue("E2E IACUC 候选项目");
    await expect(project).toHaveAccessibleDescription("自动带入");
    await project.fill("人工修订项目");
    await expect(project).toHaveAccessibleDescription("已手动调整");
    await page.getByRole("button", { name: "恢复项目名称来源值", exact: true }).press("Enter");
    await expect(project).toHaveValue("E2E IACUC 候选项目");
    await expect(project).toBeFocused();
    await expect(page.getByRole("dialog", { name: "确认保存数量统计表", exact: true })).toHaveCount(0);
    await selectQuantityRoom(page);
    await page.getByRole("button", { name: /计费扩展选项/ }).click();
    await page.getByRole("switch", { name: "全额减免", exact: true }).check();
    await iacucInput.fill("E2E-IACUC-001");
    await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("E2E负责人");
    await page.getByLabel("第 1 行结余笼数", { exact: true }).fill("2");
    await expect(page.getByRole("group", { name: "纸质数量统计表（选填）" })).toBeVisible();
    await page.getByRole("button", { name: "保存统计表", exact: true }).click();
    const confirmDialog = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
    await expect(confirmDialog).toBeVisible();
    await captureUiAudit(page, testInfo, "quantity-save-confirm", confirmDialog);
    await confirmDialog.getByRole("button", { name: "确认保存", exact: true }).press("Enter");
    const successNotice = page.getByRole("status").filter({ hasText: "统计表已保存" });
    await expect(successNotice).toBeVisible();
    const receipt = page.getByRole("status", { name: "上次成功保存的数量统计表" });
    await expect(receipt).toContainText("E2E-IACUC-001");
    await expect(receipt).toContainText(savedMonth);
    await expect(receipt).toContainText("房间 8014");
    await expect(page.getByRole("combobox", { name: "房间号", exact: true })).toHaveValue("");
    await expect(page.getByRole("combobox", { name: "IACUC 编号", exact: true })).toHaveValue("");
    await expect(page.locator("form").getByLabel("项目负责人", { exact: true })).toHaveValue("");
    await expect(page.getByLabel("第 1 行结余笼数", { exact: true })).toHaveValue("");
    await expect(successNotice).toHaveCount(0, { timeout: 10_000 });
    await expect(receipt).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("quantity-last-saved-receipt.png"), animations: "disabled" });

    await openSavedQuantitySheets(page);
    await expect(page.getByRole("heading", { level: 2, name: "已保存数量统计表", exact: true })).toBeVisible();
    await expect(receipt).toHaveCount(0);
    await openQuantityEntry(page);
    await expect(receipt).toContainText("E2E-IACUC-001");
    await expect(page.getByRole("combobox", { name: "IACUC 编号", exact: true })).toHaveValue("");
    await openSavedQuantitySheets(page);
    const actionsHeader = page
      .locator(".quantity-saved-panel .ant-table-thead th.ant-table-cell-fix-end")
      .filter({ hasText: "操作" });
    await expect(actionsHeader).toHaveText("操作");
    await expect(actionsHeader).toHaveCSS("position", "sticky");
    const actionsHeaderRight = await actionsHeader.evaluate((element) => {
      const tableBody = element.closest(".ant-table-header, .ant-table-content");
      return {
        headerRight: element.getBoundingClientRect().right,
        tableRight: tableBody?.getBoundingClientRect().right ?? 0,
      };
    });
    expect(Math.abs(actionsHeaderRight.headerRight - actionsHeaderRight.tableRight)).toBeLessThanOrEqual(1);
    const scrollOwners = await page
      .getByRole("region", { name: "已保存数量统计表", exact: true })
      .and(page.locator('[data-ui="data-table"]'))
      .evaluate((element) => {
        const content = element.querySelector<HTMLElement>(".ant-table-body, .ant-table-content");
        return {
          contentCanScroll: Boolean(content && content.scrollWidth > content.clientWidth),
          regionCanScroll: element.scrollWidth > element.clientWidth,
        };
      });
    expect(scrollOwners).toEqual({ contentCanScroll: true, regionCanScroll: false });
    await captureUiAudit(page, testInfo, "quantity-saved-list");
    const savedRow = page.getByRole("row", { name: /E2E-IACUC-001/ });
    await expect(savedRow).toBeVisible();
    await expect(savedRow).toContainText("系统管理员");
    await savedRow.getByRole("checkbox", { name: "选择 E2E-IACUC-001" }).check();
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("group", { name: "已保存统计表操作", exact: true })
      .getByRole("button", { name: "导出 PDF", exact: true })
      .click();
    const download = await downloadPromise;
    const [year, month] = savedMonth.split("-");
    const pdfMonth = `${year}年${month}月`;
    expect(download.suggestedFilename()).toBe(`实验动物数量统计表 ${pdfMonth} E2E-IACUC-001.pdf`);
    const rowActions = savedRow.locator(".quantity-saved-row-actions");
    await expect(rowActions.getByRole("button")).toHaveText(["预览", "编辑", "删除"]);
    await expect(rowActions.getByRole("button", { name: "预览", exact: true })).toHaveClass(/ant-btn-variant-filled/);
    await expect(rowActions.getByRole("button", { name: "预览", exact: true })).toHaveClass(/ant-btn-color-blue/);
    await expect(rowActions.getByRole("button", { name: "编辑", exact: true })).toHaveClass(/ant-btn-primary/);
    await expect(rowActions.getByRole("button", { name: "删除", exact: true })).toHaveClass(/ant-btn-dangerous/);
    for (const button of await rowActions.getByRole("button").all()) {
      await expect(button.locator(".ant-btn-icon")).toHaveCount(0);
      await expect(button).toHaveCSS("width", "44px");
      await expect(button).toHaveCSS("height", "24px");
    }
    await rowActions.screenshot({ path: testInfo.outputPath("saved-quantity-row-actions.png") });
    await savedRow.getByRole("button", { name: "删除", exact: true }).click();
    const deleteDialog = page.getByRole("dialog", { name: "删除数量统计表", exact: true });
    await expect(deleteDialog).toBeVisible();
    // WebKit can report the first two animation frames as stable before Ant's
    // zoom starts. Wait for entry to finish so pointer-down/up hit the same button.
    await expect(deleteDialog).not.toHaveClass(/ant-zoom-(?:appear|enter)/);
    await deleteDialog.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(savedRow).toHaveCount(0);
  },
);

test(
  "selects every saved quantity sheet across result pages",
  compatibilityCase("quantity-select-all"),
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await authenticateAuditAdmin(page, { realAnnouncements: true });
    await seedTestInfrastructure(page.request);

    const month = new Date().toISOString().slice(0, 7);
    for (const [index, id] of bulkSheetIds.entries()) {
      const created = await page.request.post("/api/quantity-sheets", {
        data: {
          sheet: {
            id,
            month,
            roomId: "room-e2e-8014",
            roomName: "8014",
            manager: "系统管理员",
            iacuc: `E2E-IACUC-BULK-${index + 1}`,
            project: `批量选择统计表 ${index + 1}`,
            pi: `E2E 批量负责人 ${index + 1}`,
            owner: "E2E 实验负责人",
            funding: `E2E-FUND-BULK-${index + 1}`,
            billingUnit: "cage_day",
            animalDetailEnabled: false,
            initialAnimalCount: 0,
            initialCageCount: 2,
            pageCount: 1,
            rows: [{ id: `${id}-row`, date: `${month}-01`, cageCount: 2 }],
          },
        },
      });
      await expect(created).toBeOK();
    }

    await openAuditWorkspace(page, "billing-quantity-saved");
    await page.getByLabel("每页显示条数").click();
    await page.getByRole("option", { name: "5 条/页", exact: true }).click();
    await page.locator(".quantity-saved-table thead").getByLabel("全选当前筛选结果统计表").check();
    const toolbar = page.getByRole("group", { name: "已保存统计表操作", exact: true });
    const selectionSummary = toolbar.getByText(/^已选 \d+ 项$/);
    await expect(selectionSummary).toBeVisible();
    const selectedCount = Number((await selectionSummary.innerText()).match(/\d+/)?.[0]);
    const totalCount = Number((await toolbar.locator(".ant-tag").innerText()).match(/\d+/)?.[0]);
    // Other specs create and delete sheets against the shared test database. The selected
    // snapshot remains valid when its source list changes between the two requests.
    expect(selectedCount).toBeGreaterThanOrEqual(bulkSheetIds.length);
    expect(selectedCount).toBeLessThanOrEqual(totalCount);
    await page.locator(".quantity-saved-pagination .ant-pagination-next").click();
    await expect(page.getByRole("checkbox", { name: /选择 E2E-IACUC-BULK-/ }).first()).toBeChecked();
    await page.getByLabel("每页显示条数").click();
    await page.getByRole("option", { name: "10 条/页", exact: true }).click();
    await expect(selectionSummary).toHaveText(`已选 ${selectedCount} 项`);
    await page.getByRole("button", { name: "月份，点击切换排序", exact: true }).click();
    await expect(selectionSummary).toHaveText(`已选 ${selectedCount} 项`);
    await expect(page.getByRole("checkbox", { name: /选择 E2E-IACUC-BULK-/ }).first()).toBeChecked();

    await page.getByRole("button", { name: "筛选IACUC", exact: true }).click();
    const filterPanel = page.locator(".table-filter-panel:visible");
    const iacucFilter = filterPanel.getByRole("checkbox", { name: /E2E-IACUC-BULK-1/ });
    await expect(iacucFilter).not.toBeChecked();
    // Ant's controlled Checkbox.Group commits its value in an effect after the click.
    await iacucFilter.click();
    await expect(iacucFilter).toBeChecked();
    await filterPanel.getByRole("button", { name: "完成", exact: true }).click();
    await expect(selectionSummary).toHaveCount(0);
    await expect(page.getByText("范围已变化，已清空选择", { exact: true })).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "清空选择", exact: true })).toHaveCount(0);
    await page.getByRole("checkbox", { name: "选择 E2E-IACUC-BULK-1", exact: true }).check();
    await toolbar.getByRole("button", { name: "清空选择", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "选择 E2E-IACUC-BULK-1", exact: true })).not.toBeChecked();
  },
);
