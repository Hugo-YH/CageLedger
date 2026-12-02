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
  const species = editor.getByRole("combobox", { name: "物种", exact: true });
  const strain = editor.getByRole("combobox", { name: "品系", exact: true });
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");

  await species.click();
  await options.getByText("豚鼠", { exact: true }).click();
  await strain.click();
  await options.getByText("Hartley", { exact: true }).click();
  await expect(strain).toHaveValue("Hartley");

  await species.click();
  await options.getByText("兔", { exact: true }).click();
  await expect(strain).toHaveValue("新西兰白兔");
  await strain.click();
  await expect(options.getByText("新西兰白兔", { exact: true })).toBeVisible();
  await expect(options.getByText("Hartley", { exact: true })).toHaveCount(0);
  await strain.fill("日本大耳白");
  await expect(editor.getByText("标准品系 日本大耳白兔", { exact: true })).toBeVisible();
  await options.getByText("日本大耳白兔", { exact: true }).click();
  await expect(strain).toHaveValue("日本大耳白兔");

  const saved = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/occupancies" && response.request().method() === "POST",
  );
  await editor.getByRole("button", { name: "保存笼位", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const { item } = (await response.json()) as { item: { id: string; species: string; strainStandard: string } };
  try {
    expect(item).toMatchObject({ species: "rabbit", strainStandard: "日本大耳白兔" });
    await expect(editor).toBeHidden();
    await cage.click();
    await expect(strain).toHaveValue("日本大耳白兔");
  } finally {
    await page.request.delete(`/api/occupancies/${item.id}`);
  }
});
