import { expect, openSettingsView, test } from "./fixtures";
import { expectWorkspaceTableScroll } from "./uiAudit";

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
});

test("imports the application summary from project information and finds PI and ledger on their own pages", async ({
  page,
}) => {
  await openSettingsView(page, "IACUC 项目信息");
  await expect(page.getByRole("heading", { name: "IACUC 项目信息", exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "检索项目负责人" })).toHaveCount(0);
  await expect(page.getByText("导入月汇总 Excel", { exact: true })).toHaveCount(0);

  const uploaded = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/iacuc-index/upload",
  );
  await page.locator('.data-import-dragger input[type="file"]').setInputFiles({
    name: "实验申请汇总表.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "动物伦理编号,动物实验名称,项目负责人,实验负责人,项目来源\nZ2099777,设置分组验收项目,设置验收负责人,设置验收实验人员,设置验收经费\n",
    ),
  });
  const response = await uploaded;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page.getByText(/最后更新/)).toBeVisible();
  const status = await page.request.get("/api/iacuc-index/status");
  expect(status.ok()).toBe(true);
  expect(await status.json()).toEqual(expect.objectContaining({ count: 1, updatedAt: expect.any(String) }));

  await page.setViewportSize({ width: 390, height: 844 });
  await openSettingsView(page, "项目负责人管理");
  await expect(page.getByRole("heading", { name: "项目负责人管理", exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "检索项目负责人", exact: true }).fill("设置验收负责人");
  const mobileRecords = page.locator("main.workspace").getByRole("article");
  await expect(mobileRecords.filter({ hasText: "设置验收负责人" })).toBeVisible();
  await expect(page.getByRole("button", { name: "设置验收负责人 的负责人身份", exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 768, height: 900 });
  const piCell = page.getByRole("cell").filter({ hasText: "设置验收负责人" });
  await expect(piCell).toBeVisible();
  await expect(piCell).toHaveText("设置验收负责人");
  await expect(page.getByText("上传 IACUC CSV", { exact: true })).toHaveCount(0);
  await expectWorkspaceTableScroll(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await openSettingsView(page, "历史台账导入");
  await expect(page.getByRole("heading", { name: "历史台账导入", exact: true })).toBeVisible();
  await expect(page.getByText("导入月汇总 Excel", { exact: true })).toBeVisible();
  await expect(page.getByText("导入欠缴汇算 Excel", { exact: true })).toBeVisible();
  await openSettingsView(page, "操作日志");
  await expect(page.getByRole("heading", { name: "操作日志", exact: true })).toBeVisible();
  await expect(mobileRecords.first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 768, height: 900 });
  await expectWorkspaceTableScroll(page);
});

test("turns off assistant usage from settings and restores it", async ({ page }) => {
  const launch = page.getByRole("button", { name: "打开 CageLedger 助手", exact: true });
  await expect(launch).toBeVisible();
  await openSettingsView(page, "业务入口设置");
  await expect(page.getByRole("heading", { name: "业务入口设置", exact: true })).toBeVisible();

  await openSettingsView(page, "AI 助手设置");
  const toggle = page.getByRole("switch", { name: "启用 AI 助手", exact: true });
  const save = page.getByRole("button", { name: "保存设置", exact: true });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await save.click();
  await expect(page.getByText("助手已停用", { exact: true })).toBeVisible();
  await expect(launch).toHaveCount(0);
  for (const path of ["catalog", "query", "ask"] as const) {
    const response =
      path === "catalog"
        ? await page.request.get("/api/assistant/catalog")
        : await page.request.post(`/api/assistant/${path}`, {
            data: path === "query" ? { dataset: "rooms" } : { question: "查询空笼位" },
          });
    expect(response.status()).toBe(403);
  }
  expect((await page.request.get("/api/assistant/settings")).status()).toBe(200);

  await toggle.click();
  await save.click();
  await expect(page.getByText("当前账号已获授权", { exact: true })).toBeVisible();
  await expect(launch).toBeVisible();
  expect((await page.request.get("/api/assistant/catalog")).status()).toBe(200);

  const allData = page.getByRole("switch", { name: "普通账号可查询全部业务数据", exact: true });
  await expect(allData).toBeChecked();
  const readScope = async () => (await (await page.request.get("/api/assistant/settings")).json()).item.allowAllData;
  try {
    await allData.click();
    await save.click();
    await expect.poll(readScope).toBe(false);
  } finally {
    await allData.click();
    await save.click();
    await expect.poll(readScope).toBe(true);
  }
});
