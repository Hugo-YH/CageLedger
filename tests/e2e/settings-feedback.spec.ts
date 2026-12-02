import { captureUiAudit } from "./uiAudit";
import type { Route } from "@playwright/test";
import type { CageRack, CageSlot } from "../../src/contracts/infrastructure";
import { chooseCageRoom, ensureTestInfrastructure, expect, openSettingsView, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
});

test("account forms keep their own labels and show create, edit and delete failures", async ({ page }, testInfo) => {
  const users = ["甲", "乙"].map((name, index) => ({
    id: `mock-${index}`,
    username: `account-${index}`,
    displayName: name,
    role: "room_admin",
    roomIds: [],
    updatedAt: "1",
  }));
  let pending: Route | undefined;
  let creates = 0;
  await page.route("**/api/users", (route) => {
    if (route.request().method() === "POST") {
      creates += 1;
      pending = route;
    } else return route.fulfill({ json: { users } });
  });
  await page.route("**/api/users/mock-*", (route) =>
    route.fulfill({
      status: 403,
      json: { error: route.request().method() === "DELETE" ? "账号无法删除" : "账号无法保存" },
    }),
  );
  await openSettingsView(page, "工作人员管理");
  for (const name of ["甲", "乙"]) await page.getByRole("button", { name: new RegExp(`${name} account-`) }).click();
  const fields = page.locator(".user-fields-react");
  await expect(fields).toHaveCount(3);
  const ids = await fields.locator("input[id]").evaluateAll((inputs) => inputs.map((input) => input.id));
  expect(new Set(ids).size).toBe(ids.length);
  const create = page.locator(".settings-side-panel");
  await create.getByLabel("登录名", { exact: true }).fill("new-account");
  await create.getByLabel("显示姓名", { exact: true }).fill("新账号");
  await create.getByLabel("初始密码", { exact: true }).fill("test-password");
  await create.getByRole("button", { name: "创建账号" }).click();
  await expect.poll(() => creates).toBe(1);
  await expect(create.getByRole("button", { name: "创建账号" })).toHaveClass(/ant-btn-loading/);
  await pending?.fulfill({ status: 409, json: { error: "登录名已存在" } });
  await expect(create.getByRole("alert")).toContainText("登录名已存在");
  await expect(create.getByLabel("登录名", { exact: true })).toHaveValue("new-account");
  const editor = page.locator(".settings-user-collapse .ant-collapse-item").filter({ hasText: "account-0" });
  await editor.getByLabel("显示姓名", { exact: true }).fill("甲的未保存草稿");
  await editor.getByRole("button", { name: "保存账号" }).click();
  await expect(editor.getByRole("alert")).toContainText("账号无法保存");
  await expect(editor.getByLabel("显示姓名", { exact: true })).toHaveValue("甲的未保存草稿");
  await editor.getByRole("button", { name: "删除账号" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("alert")).toContainText("账号无法删除");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(editor).toBeVisible();
  await captureUiAudit(page, testInfo, "account-errors");
});

test("infrastructure save and delete failures stay in the open dialog", async ({ page }, testInfo) => {
  await ensureTestInfrastructure(page);
  await openSettingsView(page, "房间管理");
  let requests = 0;
  await page.route("**/api/infrastructure", (route) => {
    requests += 1;
    return route.fulfill({ status: 409, json: { error: "基础设施冲突，请重新核对" } });
  });
  await page.getByRole("button", { name: "新增饲养间", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("饲养间名称", { exact: true }).fill("未保存的测试房间");
  await dialog.getByRole("button", { name: "保存饲养间", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("基础设施冲突，请重新核对");
  await expect(dialog.getByLabel("饲养间名称", { exact: true })).toHaveValue("未保存的测试房间");
  await captureUiAudit(page, testInfo, "room-editor-error", dialog);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改并离开", exact: true }).click();
  const rack = page.locator(".settings-rack-row").first();
  await rack.getByRole("button", { name: "删除", exact: true }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("alert")).toContainText("基础设施冲突，请重新核对");
  expect(requests).toBe(2);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(rack).toBeVisible();
});

test("room edits and rack expansion persist through the real settings forms without replacing existing slots", async ({
  page,
}) => {
  const name = `设置保存 ${crypto.randomUUID()}`;
  const id = crypto.randomUUID();
  const created = await page.request.post("/api/rooms", { data: { item: { id, name, facility: "zhujiang" } } });
  expect(created.status()).toBe(201);
  await openSettingsView(page, "房间管理");
  const card = page.locator(".settings-room-card").filter({ hasText: name });
  await card.getByRole("button", { name: "编辑房间", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("饲养间名称", { exact: true }).fill(name + " 已编辑");
  await dialog.getByRole("button", { name: "保存饲养间", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText(name + " 已编辑");
  await card.getByRole("button", { name: "在此房间新增笼架", exact: true }).click();
  await dialog.getByLabel("行数", { exact: true }).fill("1");
  await dialog.getByLabel("列数", { exact: true }).fill("2");
  await dialog.getByRole("button", { name: "保存笼架", exact: true }).click();
  await expect(dialog).toBeHidden();
  const structure = await page.request.get("/api/infrastructure/structure");
  const rack = ((await structure.json()) as { racks: Array<{ id: string; roomId: string }> }).racks.find(
    (item) => item.roomId === id,
  );
  expect(rack).toBeTruthy();
  const readSlots = async () => {
    const response = await page.request.get(`/api/infrastructure/racks/${rack!.id}/slots`);
    expect(response.ok()).toBeTruthy();
    return ((await response.json()) as { items: Array<{ id: string }> }).items.map((slot) => slot.id);
  };
  const original = await readSlots();
  expect(original).toHaveLength(2);
  await card.locator(".settings-rack-row").getByRole("button", { name: "编辑", exact: true }).click();
  await dialog.getByLabel("列数", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "保存笼架", exact: true }).click();
  await expect(dialog).toBeHidden();
  const expanded = await readSlots();
  expect(expanded).toHaveLength(3);
  expect(expanded).toEqual(expect.arrayContaining(original));
});

test("natural number rack slots are saved in row order and shown on the cage map", async ({ page }) => {
  const id = crypto.randomUUID();
  const name = `生物岛编号测试 ${id.slice(0, 8)}`;
  const response = await page.request.post("/api/rooms", { data: { item: { id, name, facility: "bioisland" } } });
  expect(response.status()).toBe(201);
  await openSettingsView(page, "房间管理");
  const room = page.locator(".settings-room-card").filter({ hasText: name });
  await room.getByRole("button", { name: "在此房间新增笼架" }).click();
  const create = page.getByRole("dialog", { name: "新增笼架" });
  const start = create.getByRole("spinbutton", { name: "起始序号" });
  const save = create.getByRole("button", { name: "保存笼架" });
  await expect(start).toHaveCount(0);
  await create.getByRole("spinbutton", { name: "行数" }).fill("3");
  await create.getByRole("spinbutton", { name: "列数" }).fill("3");
  await create.getByRole("combobox", { name: "笼位编号规则" }).click();
  await page.locator(".ant-select-dropdown").filter({ visible: true }).getByText("连续数字（自然序号）").click();
  await start.fill("0");
  await expect(save).toBeDisabled();
  await start.fill("5");
  await save.click();
  await expect(create).toBeHidden();

  const structure = await page.request.get("/api/infrastructure/structure");
  const rack = ((await structure.json()) as { racks: CageRack[] }).racks.find((item) => item.roomId === id)!;
  expect(rack).toMatchObject({ index: 1, slotNumberStart: 5 });
  const readSlots = async () => {
    const response = await page.request.get(`/api/infrastructure/racks/${rack.id}/slots`);
    expect(response.ok()).toBe(true);
    return ((await response.json()) as { items: CageSlot[] }).items;
  };
  const original = await readSlots();
  expect(original.map(({ row, col, code }) => [row, col, code])).toEqual([
    [1, 1, "5"],
    [1, 2, "6"],
    [1, 3, "7"],
    [2, 1, "8"],
    [2, 2, "9"],
    [2, 3, "10"],
    [3, 1, "11"],
    [3, 2, "12"],
    [3, 3, "13"],
  ]);

  await room.getByRole("button", { name: "编辑", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑笼架" });
  await edit.getByRole("spinbutton", { name: "列数" }).fill("4");
  await expect(edit.getByRole("combobox", { name: "笼位编号规则" })).toHaveCount(0);
  await edit.getByRole("button", { name: "保存笼架" }).click();
  await expect(edit).toBeHidden();
  const expanded = await readSlots();
  expect(expanded.filter((slot) => slot.col <= 3)).toEqual(original);
  expect(expanded.filter((slot) => slot.col === 4).map((slot) => slot.code)).toEqual(["14", "15", "16"]);

  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await chooseCageRoom(page, name);
  const map = page.getByRole("region", { name: "房间笼架布局" });
  await map.getByRole("button", { name: new RegExp(`^${name} 01 号笼架`) }).click();
  await expect(map.getByRole("button", { name: `${name}-01-5，空位`, exact: true })).toBeVisible();
  await expect(map.getByRole("button", { name: `${name}-01-13，空位`, exact: true })).toBeVisible();
});

test("manual cage numbers retain their positions during creation and expansion", async ({ page }) => {
  const id = crypto.randomUUID();
  const name = `自由编号测试 ${id.slice(0, 8)}`;
  const response = await page.request.post("/api/rooms", { data: { item: { id, name, facility: "bioisland" } } });
  expect(response.status()).toBe(201);
  await openSettingsView(page, "房间管理");
  const room = page.locator(".settings-room-card").filter({ hasText: name });
  const field = (row: number, col: number) => `第 ${row} 行第 ${col} 列笼位编号`;
  await room.getByRole("button", { name: "在此房间新增笼架" }).click();
  const create = page.getByRole("dialog", { name: "新增笼架" });
  const save = create.getByRole("button", { name: "保存笼架" });
  await create.getByRole("combobox", { name: "笼位编号规则" }).click();
  await page.locator(".ant-select-dropdown").filter({ visible: true }).getByText("自由编号", { exact: true }).click();
  const lastPosition = create.getByLabel(field(6, 10));
  await lastPosition.scrollIntoViewIfNeeded();
  await expect(lastPosition).toBeInViewport();
  await create.getByRole("spinbutton", { name: "行数" }).fill("2");
  await create.getByRole("spinbutton", { name: "列数" }).fill("2");
  await expect(save).toBeDisabled();
  await create.getByLabel(field(1, 1)).fill("07");
  await create.getByLabel(field(1, 2)).fill("B-14");
  await create.getByLabel(field(2, 1)).fill("2");
  await create.getByLabel(field(2, 2)).fill(" 07 ");
  await expect(create.getByText("请修改重复的笼位编号")).toBeVisible();
  await expect(save).toBeDisabled();
  await create.getByLabel(field(2, 2)).fill("A-4");
  await save.click();
  await expect(create).toBeHidden();

  const structure = await page.request.get("/api/infrastructure/structure");
  const rack = ((await structure.json()) as { racks: CageRack[] }).racks.find((item) => item.roomId === id)!;
  expect(rack.slotNumbering).toBe("manual");
  const readSlots = async () => {
    const result = await page.request.get(`/api/infrastructure/racks/${rack.id}/slots`);
    expect(result.ok()).toBe(true);
    return ((await result.json()) as { items: CageSlot[] }).items;
  };
  const original = await readSlots();
  expect(original.map(({ row, col, code }) => [row, col, code])).toEqual([
    [1, 1, "07"],
    [1, 2, "B-14"],
    [2, 1, "2"],
    [2, 2, "A-4"],
  ]);

  await room.getByRole("button", { name: "编辑", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑笼架" });
  await edit.getByRole("spinbutton", { name: "列数" }).fill("3");
  await expect(edit.getByLabel(field(1, 1))).toHaveCount(0);
  await expect(edit.getByRole("cell", { name: "07", exact: true })).toBeVisible();
  await edit.getByLabel(field(1, 3)).fill("18");
  await edit.getByLabel(field(2, 3)).fill("C-9");
  await edit.getByRole("button", { name: "保存笼架" }).click();
  await expect(edit).toBeHidden();
  const expanded = await readSlots();
  expect(expanded.filter((slot) => slot.col < 3)).toEqual(original);
  expect(expanded.filter((slot) => slot.col === 3).map((slot) => slot.code)).toEqual(["18", "C-9"]);

  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await chooseCageRoom(page, name);
  const map = page.getByRole("region", { name: "房间笼架布局" });
  await map.getByRole("button", { name: new RegExp(`^${name} 01 号笼架`) }).click();
  await expect(map.getByRole("button", { name: `${name}-01-07，空位`, exact: true })).toBeVisible();
  await expect(map.getByRole("button", { name: `${name}-01-C-9，空位`, exact: true })).toBeVisible();
});

test("rack axis labels save swapped, descending and irregular cage numbers by physical position", async ({ page }) => {
  const id = crypto.randomUUID();
  const name = `行列编号测试 ${id.slice(0, 8)}`;
  const roomResponse = await page.request.post("/api/rooms", { data: { item: { id, name } } });
  expect(roomResponse.status()).toBe(201);
  await openSettingsView(page, "房间管理");
  const room = page.locator(".settings-room-card").filter({ hasText: name });
  const create = page.getByRole("dialog", { name: "新增笼架", exact: true });
  const selectOption = async (label: string, option: string) => {
    await create.getByRole("combobox", { name: label, exact: true }).click();
    await page.locator(".ant-select-dropdown:visible").getByText(option, { exact: true }).click();
  };
  const startRack = async () => {
    await room.getByRole("button", { name: "在此房间新增笼架" }).click();
    await create.getByRole("spinbutton", { name: "行数" }).fill("4");
    await create.getByRole("spinbutton", { name: "列数" }).fill("4");
    await selectOption("笼位编号规则", "按行列标签组合");
  };
  const rows = create.getByRole("textbox", { name: "从上到下的行标签" });
  const cols = create.getByRole("textbox", { name: "从左到右的列标签" });
  const save = create.getByRole("button", { name: "保存笼架" });
  await startRack();
  await rows.fill("ABCD");
  await cols.fill("123");
  await expect(save).toBeDisabled();
  await cols.fill("1234");
  await expect(create.getByText("左上角 A1 · 右下角 D4", { exact: true })).toBeVisible();
  await save.click();
  await expect(create).toBeHidden();

  await startRack();
  await rows.fill("6543");
  await cols.fill("HIGG");
  await expect(save).toBeDisabled();
  await cols.fill("HIGK");
  await selectOption("编号拼接顺序", "行标签在前");
  await expect(create.getByText("左上角 6H · 右下角 3K", { exact: true })).toBeVisible();
  await selectOption("编号拼接顺序", "自动判断");
  await expect(create.getByText("左上角 H6 · 右下角 K3", { exact: true })).toBeVisible();
  await save.click();
  await expect(create).toBeHidden();

  const structure = await page.request.get("/api/infrastructure/structure");
  expect(structure.ok()).toBe(true);
  const racks = ((await structure.json()) as { racks: CageRack[] }).racks.filter((rack) => rack.roomId === id);
  const readSlots = async (index: number) => {
    const rack = racks.find((item) => item.index === index)!;
    const response = await page.request.get(`/api/infrastructure/racks/${rack.id}/slots`);
    expect(response.ok()).toBe(true);
    return ((await response.json()) as { items: CageSlot[] }).items;
  };
  const swapped = await readSlots(1);
  expect(swapped.filter((slot) => slot.row === 2).map((slot) => slot.code)).toEqual(["B1", "B2", "B3", "B4"]);
  const descending = await readSlots(2);
  expect(descending.map((slot) => slot.code)).toEqual([
    "H6",
    "I6",
    "G6",
    "K6",
    "H5",
    "I5",
    "G5",
    "K5",
    "H4",
    "I4",
    "G4",
    "K4",
    "H3",
    "I3",
    "G3",
    "K3",
  ]);

  await room
    .locator(".settings-rack-row")
    .filter({ has: page.getByText("笼架 2", { exact: true }) })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  const edit = page.getByRole("dialog", { name: "编辑笼架", exact: true });
  await edit.getByRole("spinbutton", { name: "列数" }).fill("5");
  for (const [index, code] of ["L6", "L5", "L4", "L3"].entries()) {
    await edit.getByLabel(`第 ${index + 1} 行第 5 列笼位编号`).fill(code);
  }
  await edit.getByRole("button", { name: "保存笼架" }).click();
  await expect(edit).toBeHidden();
  const expanded = await readSlots(2);
  expect(expanded.filter((slot) => slot.col < 5)).toEqual(descending);

  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await chooseCageRoom(page, name);
  const map = page.getByRole("region", { name: "房间笼架布局" });
  await map.getByRole("button", { name: new RegExp(`^${name} 02 号笼架`) }).click();
  await expect(map.getByRole("button", { name: `${name}-02-H6，空位`, exact: true })).toBeVisible();
  await expect(map.getByRole("button", { name: `${name}-02-K3，空位`, exact: true })).toBeVisible();
});

test("room cards and facility room options sort by the room number across animal types", async ({ page }) => {
  const identity = crypto.randomUUID();
  const names = ["猴检疫间", "兔饲养间8", "兔饲养间9", "豚鼠饲养间7", "豚鼠饲养间6"];
  for (const [index, name] of names.entries()) {
    const response = await page.request.post("/api/rooms", {
      data: { item: { id: `${identity}-${index}`, name, facility: "zhujiang" } },
    });
    expect(response.status()).toBe(201);
  }

  await openSettingsView(page, "房间管理");
  const matchingNames = /^(猴检疫间|豚鼠饲养间[67]|兔饲养间(?:8|9|10))$/;
  const roomNames = page.locator(".settings-room-header strong").filter({ hasText: matchingNames });
  await expect(roomNames).toHaveText(["猴检疫间", "豚鼠饲养间6", "豚鼠饲养间7", "兔饲养间8", "兔饲养间9"]);
  await page
    .locator(".settings-room-card")
    .filter({ has: page.getByText("兔饲养间8", { exact: true }) })
    .getByRole("button", { name: "编辑房间" })
    .click();
  const dialog = page.getByRole("dialog", { name: "编辑饲养间" });
  await dialog.getByLabel("饲养间名称", { exact: true }).fill("兔饲养间10");
  await dialog.getByRole("button", { name: "保存饲养间" }).click();
  await expect(dialog).toBeHidden();
  const updatedNames = ["猴检疫间", "豚鼠饲养间6", "豚鼠饲养间7", "兔饲养间9", "兔饲养间10"];
  await expect(roomNames).toHaveText(updatedNames);

  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await page.getByRole("combobox", { name: "设施" }).click();
  const dropdown = page.locator(".ant-select-dropdown").filter({ visible: true });
  await dropdown.getByText("珠江新城设施", { exact: true }).click();
  await page.getByRole("combobox", { name: "房间", exact: true }).click();
  await expect(dropdown.locator(".ant-select-item-option-content").filter({ hasText: matchingNames })).toHaveText(
    updatedNames,
  );
});
