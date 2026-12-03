import { expect, test } from "./fixtures";

test("compares facility charges in the answer and keeps each facility paired with its total on a phone", async ({
  page,
}, testInfo) => {
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  const iacuc = "Z2099351";
  const csv = `动物伦理编号,动物实验名称,项目负责人,实验负责人,项目来源\n${iacuc},设施分组界面验收,测试负责人,测试实验员,测试经费\n`;
  await expect(
    await page.request.post("/api/iacuc-index/upload", {
      multipart: { file: { name: "assistant-facilities.csv", mimeType: "text/csv", buffer: Buffer.from(csv) } },
    }),
  ).toBeOK();
  const created: { id: string; updatedAt: string }[] = [];
  try {
    for (const [facility, quantity] of [
      ["bioisland", 2],
      ["zhujiang", 3],
    ] as const) {
      const saved = await page.request.post("/api/technical-services/sheets", {
        data: {
          sheet: {
            id: `e2e-assistant-grouped-${facility}-${Date.now()}`,
            iacuc,
            month: "2026-11",
            facility,
            customerType: "internal",
            serviceId: "large_eye_drops",
            rows: [{ date: "2026-11-07", quantity }],
          },
        },
      });
      await expect(saved).toBeOK();
      created.push((await saved.json()).item);
    }
    const reference = await page.request.post("/api/assistant/query", {
      data: {
        dataset: "technical_service_sheets",
        filters: [{ field: "month", op: "eq", value: "2026-11" }],
        groupBy: ["facility"],
        metrics: [{ op: "sum", field: "amount", as: "fee" }],
      },
    });
    await expect(reference).toBeOK();
    const rows: { facility: string; fee: number }[] = (await reference.json()).rows;
    expect(rows.map(({ facility }) => facility)).toEqual(expect.arrayContaining(["bioisland", "zhujiang"]));

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/app");
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const drawer = page.getByRole("dialog", { name: "CageLedger 助手" });
    const input = drawer.getByRole("textbox", { name: "业务查询问题" });
    await input.fill("2026年11月各设施的技术服务费合计多少元？");
    await input.press("Enter");
    const answer = drawer.locator(".assistant-conclusion");
    const disclosure = drawer.getByRole("button", { name: "查看依据" });
    const names = new Map([
      ["bioisland", "生物岛"],
      ["zhujiang", "珠江新城"],
    ]);
    for (const { facility, fee } of rows) {
      await expect(answer).toContainText(names.get(facility) || facility);
      await expect(answer).toContainText(fee.toLocaleString("zh-CN", { minimumFractionDigits: 2 }));
    }
    await expect(drawer.getByLabel("已应用的查询范围")).toContainText("2026-11");
    await drawer.screenshot({ path: testInfo.outputPath("grouped-desktop.png"), animations: "disabled" });
    await disclosure.click();
    await page.setViewportSize({ width: 390, height: 844 });
    const newTopic = drawer.getByRole("button", { name: "新话题" });
    await expect(newTopic).toBeVisible();
    expect((await newTopic.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await drawer.getByRole("button", { name: "清空对话" }).boundingBox())!.width).toBeGreaterThanOrEqual(44);
    const list = drawer.getByRole("list", { name: "技术服务明细" });
    for (const { facility, fee } of rows) {
      const item = list.getByRole("listitem").filter({ hasText: names.get(facility) || facility });
      await expect(item).toContainText(fee.toLocaleString("zh-CN", { minimumFractionDigits: 2 }));
    }
    await drawer.screenshot({ path: testInfo.outputPath("grouped-mobile.png"), animations: "disabled" });
  } finally {
    for (const { id, updatedAt } of created) {
      await expect(
        await page.request.delete(`/api/technical-services/sheets/${id}`, {
          data: { expectedUpdatedAt: updatedAt },
        }),
      ).toBeOK();
    }
  }
});
