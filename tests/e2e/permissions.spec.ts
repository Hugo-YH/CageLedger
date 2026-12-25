import { compatibilityCase } from "./compatibilityCases";
import { ensureTestInfrastructure, expect, openSettingsView, test } from "./fixtures";

test("admin can create infrastructure and manage a room account", async ({ page }) => {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);
  await openSettingsView(page, "房间管理");
  const roomName = `E2E 测试饲养间 ${Date.now()}`;
  await page.getByRole("button", { name: "新增饲养间", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("饲养间名称", { exact: true }).fill(roomName);
  await page.getByLabel("区域", { exact: true }).fill("E2E 区域");
  await page.getByRole("button", { name: "保存饲养间", exact: true }).click();
  await expect(page.locator("#root").getByText(roomName, { exact: true })).toBeVisible();
  await openSettingsView(page, "工作人员管理");
  await page.getByLabel("登录名", { exact: true }).fill("e2e_room_admin");
  await page.getByLabel("显示姓名", { exact: true }).fill("E2E 房间管理员");
  await page.getByLabel("初始密码", { exact: true }).fill("e2e-password");
  await page.getByPlaceholder("搜索饲养间").first().fill(roomName);
  const source = page.getByRole("group", { name: "可授权饲养间", exact: true });
  await source.getByRole("checkbox", { name: roomName, exact: true }).check();
  await page.getByRole("button", { name: "授权", exact: true }).click();
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  const userItem = page.locator(".settings-user-collapse .ant-collapse-item").filter({ hasText: "E2E 房间管理员" });
  await expect(userItem).toBeVisible();
  await userItem.locator(".ant-collapse-header").click();
  await userItem.getByRole("button", { name: "删除账号", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(userItem).toHaveCount(0);
});

test("mobile room grants preserve hidden selections across filtering and desktop layout", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  const username = page.getByLabel("用户名", { exact: true });
  await expect(username).toHaveCSS("font-size", "16px");
  await username.fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("tab", { name: "更多", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);
  await openSettingsView(page, "工作人员管理");
  const loginName = page.getByRole("textbox", { name: "登录名", exact: true });
  await expect(loginName).toHaveAttribute("aria-required", "true");
  await loginName.fill("e2e_mobile_room_draft");
  const group = page.getByRole("group", { name: "饲养间授权", exact: true });
  const room = group.getByRole("checkbox", { name: "8014", exact: true });
  await room.press("Space");
  await expect(room).toHaveAttribute("aria-checked", "true");
  await group.getByLabel("搜索饲养间", { exact: true }).fill("查无此间");
  await expect(room).toHaveCount(0);
  await page.setViewportSize({ width: 1180, height: 900 });
  await expect(loginName).toHaveValue("e2e_mobile_room_draft");
  await expect(loginName).toHaveAttribute("aria-required", "true");
  const target = page.getByRole("group", { name: "已授权饲养间", exact: true });
  await expect(target.getByRole("checkbox", { name: "8014", exact: true })).toBeVisible();
  const source = page.getByRole("group", { name: "可授权饲养间", exact: true });
  await expect(source.getByRole("checkbox", { name: "8014", exact: true })).toHaveCount(0);
});

test(
  "room administrator keeps the server-side permission boundary",
  compatibilityCase("room-permissions"),
  async ({ page }) => {
    // Use the browser's authenticated transport for this boundary check. The
    // runner's shared Node HTTP pool can reuse a closing dev-proxy connection.
    async function browserRequest(method: string, path: string, data?: Record<string, unknown>) {
      return page.evaluate(
        async ({ method, path, data }) => {
          const response = await fetch(path, {
            method,
            headers: data ? { "Content-Type": "application/json" } : undefined,
            body: data ? JSON.stringify(data) : undefined,
          });
          return { ok: response.ok, status: response.status, body: (await response.json()) as unknown };
        },
        { method, path, data },
      );
    }
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
    const roomId = `room-permissions-${Date.now()}`;
    const room = await browserRequest("POST", "/api/rooms", {
      item: { id: roomId, name: roomId, area: "E2E", facility: "zhujiang" },
    });
    expect(room.status).toBe(201);
    const username = `e2e_room_${Date.now()}`;
    const createResponse = await browserRequest("POST", "/api/users", {
      username,
      displayName: "E2E 权限管理员",
      password: "e2e-password",
      role: "room_admin",
      roomIds: [roomId],
    });
    expect(createResponse.ok).toBeTruthy();
    const created = createResponse.body as { user: { id: string } };
    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    await page.getByLabel("用户名", { exact: true }).fill(username);
    await page.getByLabel("密码", { exact: true }).fill("e2e-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByText("房间管理员 · 1 个饲养间", { exact: true })).toBeVisible();
    await openSettingsView(page, "房间管理");
    await expect(page.getByRole("button", { name: "新增饲养间", exact: true })).toHaveCount(0);
    const usersResponse = await browserRequest("GET", "/api/users");
    expect(usersResponse.status).toBe(403);
    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByText("管理员 · 全部饲养间", { exact: true })).toBeVisible();
    expect((await browserRequest("DELETE", `/api/users/${created.user.id}`)).ok).toBeTruthy();
    expect((await browserRequest("DELETE", `/api/rooms/${roomId}`)).ok).toBeTruthy();
  },
);
