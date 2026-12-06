import type { RoomWorkspace } from "../../src/contracts/infrastructure";
import { chooseCageRoom, ensureTestInfrastructure, expect, test } from "./fixtures";

test("mobile cage editor defaults a rabbit strain and keeps a different selection after saving", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const cages = page.getByRole("tab", { name: "笼位", exact: true });
  await expect(cages).toBeVisible();
  await ensureTestInfrastructure(page);
  await cages.click();
  await chooseCageRoom(page, "8014");

  const map = page.getByRole("region", { name: "房间笼架布局", exact: true });
  await map.getByRole("button", { name: /^8014 01 号笼架/ }).click();
  const cage = map.getByRole("button", { name: /^8014-01-B1/ });
  await cage.click();
  const editor = page.getByRole("dialog", { name: "编辑笼位 8014-01-B1", exact: true });
  const species = editor.getByRole("button", { name: "物种", exact: true });
  const strain = editor.getByRole("combobox", { name: "品系", exact: true });
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
  async function chooseSpecies(name: string) {
    await species.click();
    const picker = page.getByRole("dialog", { name: "物种", exact: true });
    await picker.getByText(name, { exact: true }).click();
    await expect(picker.getByRole("button", { name: `当前选择的是：${name}` })).toBeAttached();
    await picker.getByRole("button", { name: "确定", exact: true }).click();
    await expect(species).toHaveText(name);
  }

  await chooseSpecies("豚鼠");
  await strain.click();
  await options.getByText("Hartley", { exact: true }).click();
  await expect(strain).toHaveValue("Hartley");

  await chooseSpecies("兔");
  await expect(strain).toHaveValue("新西兰兔");
  await strain.click();
  await expect(options.getByText("新西兰兔", { exact: true })).toBeVisible();
  await expect(options.getByText("Hartley", { exact: true })).toHaveCount(0);
  await editor.getByLabel("规格（体重/日龄）", { exact: true }).focus();

  const save = editor.getByRole("button", { name: "保存笼位", exact: true });
  const created = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/occupancies" && response.request().method() === "POST",
  );
  await save.click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { item } = (await response.json()) as { item: { id: string; species: string; strainStandard: string } };
  try {
    expect(item).toMatchObject({ species: "rabbit", strainStandard: "新西兰兔" });
    await expect(editor).toBeHidden();
    await cage.click();
    await expect(strain).toHaveValue("新西兰兔");

    await strain.fill("日本大耳白");
    await expect(editor.getByText("标准品系 日本大耳白兔", { exact: true })).toBeVisible();
    await options.getByText("日本大耳白兔", { exact: true }).click();
    await expect(strain).toHaveValue("日本大耳白兔");

    const updated = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/occupancies/${item.id}` && response.request().method() === "PUT",
    );
    await save.click();
    const updatedResponse = await updated;
    expect(updatedResponse.status()).toBe(200);
    expect(await updatedResponse.json()).toMatchObject({
      item: { id: item.id, species: "rabbit", strainStandard: "日本大耳白兔" },
    });
    await expect(editor).toBeHidden();
    await cage.click();
    await expect(strain).toHaveValue("日本大耳白兔");
  } finally {
    await page.request.delete(`/api/occupancies/${item.id}`);
  }
});

test("desktop batch editor saves rabbit animal fields on both cages with their own codes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const cages = page.getByRole("menuitem", { name: /笼位管理/ });
  await expect(cages).toBeVisible();
  await ensureTestInfrastructure(page);
  await cages.click();
  await chooseCageRoom(page, "8014");

  const toolbar = page.getByRole("group", { name: "笼位图操作", exact: true });
  const map = page.getByRole("region", { name: "房间笼架布局", exact: true });
  await toolbar.getByRole("button", { name: "多选录入", exact: true }).click();
  await map.getByRole("button", { name: /^8014 01 号笼架/ }).click();
  await toolbar.getByRole("button", { name: "全选当前", exact: true }).click();
  await toolbar.getByRole("button", { name: "批量编辑", exact: true }).click();

  const editor = page.getByRole("dialog", { name: "批量编辑 2 个笼位", exact: true });
  const species = editor.getByRole("combobox", { name: "物种", exact: true });
  const strain = editor.getByRole("combobox", { name: "品系", exact: true });
  await expect(editor.getByText(/保留各笼物种/)).toBeVisible();
  await species.click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").getByText("兔", { exact: true }).click();
  await expect(strain).toHaveValue("新西兰兔");
  await strain.fill("日本大耳白");
  await expect(editor.getByText("标准品系 日本大耳白兔", { exact: true })).toBeVisible();
  await editor.getByLabel("动物数量", { exact: true }).fill("2");
  await editor.getByLabel("规格（体重/日龄）", { exact: true }).fill("3 kg");

  const marker = `E2E 批量动物资料 ${crypto.randomUUID()}`;
  await editor.getByLabel("备注", { exact: true }).fill(marker);
  const readBatchRecords = async () => {
    const response = await page.request.get("/api/infrastructure/rooms/room-e2e-8014?view=cages");
    expect(response.ok()).toBe(true);
    const room = (await response.json()) as RoomWorkspace;
    return room.occupancies.filter(({ notes }) => notes === marker);
  };

  try {
    await editor.getByRole("button", { name: "批量保存", exact: true }).click();
    await expect(editor).toBeHidden();
    const records = await readBatchRecords();
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining(
        [
          { slotId: "slot-e2e-8014-a01", cageCode: "8014-01-A1" },
          { slotId: "slot-e2e-8014-a02", cageCode: "8014-01-B1" },
        ].map((cage) =>
          expect.objectContaining({
            ...cage,
            species: "rabbit",
            strainStandard: "日本大耳白兔",
            animalCount: 2,
            specification: "3 kg",
          }),
        ),
      ),
    );
  } finally {
    const records = await readBatchRecords();
    await Promise.all(records.map(({ id }) => page.request.delete(`/api/occupancies/${id}`)));
  }
});
