import { ensureTestInfrastructure, expect, test } from "./fixtures";

test("administrator opens the assistant, queries business data and locates a slot", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);

  // Substitute the external model's plan. Use the real authorized query API for
  // the result and its navigation identifiers.
  await page.route("**/api/assistant/ask", async (route) => {
    expect(route.request().postDataJSON().question).toBe("8014 饲养间有哪些空笼位？");
    const response = await page.request.post("/api/assistant/query", {
      data: {
        dataset: "slots",
        select: ["room.name", "rack.name", "id"],
        filters: [
          { field: "roomId", op: "eq", value: "room-e2e-8014" },
          { field: "available", op: "eq", value: true },
        ],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await route.fulfill({ json: { answer: "查询结果如下。", results: [await response.json()] } });
  });

  const launch = page.getByRole("button", { name: "打开 CageLedger 助手" });
  await launch.click();
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  await expect(assistant).toBeVisible();
  await assistant.getByRole("textbox", { name: "业务查询问题" }).fill("8014 饲养间有哪些空笼位？");
  await assistant.getByRole("button", { name: "查询", exact: true }).click();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a01" })).toBeVisible();

  await assistant
    .getByRole("row")
    .filter({ hasText: "slot-e2e-8014-a01" })
    .getByRole("button", { name: "定位记录" })
    .click();
  await expect(assistant).not.toBeVisible();
  await expect(page.getByRole("heading", { name: /编辑笼位 8014-01-A1/ })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  await launch.click();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a01" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(assistant).toBeVisible();
  const bounds = await assistant.boundingBox();
  expect(bounds?.width).toBeLessThanOrEqual(390);
});
