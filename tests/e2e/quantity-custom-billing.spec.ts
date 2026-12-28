import { authenticateAuditAdmin, openAuditWorkspace } from "./auditSession";
import {
  expect,
  openSavedQuantitySheets,
  selectAntOptionByKeyboard,
  selectQuantityPaperAttachment,
  test,
} from "./fixtures";

let generatedSheetId = "";
test.afterEach(async ({ page }) => {
  if (!generatedSheetId) return;
  const response = await page.request.get(`/api/quantity-sheets/${generatedSheetId}`);
  if (response.ok()) {
    const { item } = await response.json();
    const removed = await page.request.delete(`/api/quantity-sheets/${generatedSheetId}`, {
      data: { expectedUpdatedAt: item.updatedAt },
    });
    expect(removed.ok(), await removed.text()).toBeTruthy();
  }
  generatedSheetId = "";
});

test("full-balance custom pricing saves without a fixed count and restores on edit", async ({ page }, testInfo) => {
  await authenticateAuditAdmin(page, { realAnnouncements: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const existingRooms = (await (await page.request.get("/api/quantity-sheet-rooms")).json()) as {
    items: Array<{ id: string; name: string }>;
  };
  const existingRoom = existingRooms.items.find((item) => item.id === "room-custom-all");
  if (existingRoom) expect(existingRoom.name).toBe("E2E 全部自定义兔房");
  else {
    const room = await page.request.post("/api/rooms", {
      data: {
        item: {
          id: "room-custom-all",
          name: "E2E 全部自定义兔房",
          facility: "bioisland",
          defaultSpecies: "rabbit",
          defaultBillingItem: "rabbit",
          defaultCustomerType: "internal",
          roomManager: "测试管理员",
        },
      },
    });
    expect(room.ok(), await room.text()).toBe(true);
  }
  await openAuditWorkspace(page, "billing-quantity-entry");
  const rooms = (await (await page.request.get("/api/quantity-sheet-rooms")).json()) as {
    items: Array<{ id: string }>;
  };
  const roomIndex = rooms.items.findIndex((item) => item.id === "room-custom-all");
  expect(roomIndex).toBeGreaterThanOrEqual(0);
  await selectAntOptionByKeyboard(page, page.getByRole("combobox", { name: "房间号", exact: true }), roomIndex + 1);
  await expect(page.locator(".quantity-room-select")).toContainText("E2E 全部自定义兔房");
  await expect(page.getByRole("switch", { name: "动物数量", exact: true })).toBeChecked();
  await expect(page.getByRole("switch", { name: "动物数量", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill("E2E-ALL-CUSTOM");
  await page.locator("form").getByLabel("项目负责人", { exact: true }).fill("E2E 全部自定义负责人");
  await page.getByLabel("第 1 行结余总数", { exact: true }).fill("47");
  await expect(page.getByText("笼数留空时按一只一笼补齐")).toBeVisible();
  await expect(page.getByLabel("第 1 行结余笼数", { exact: true })).toHaveAttribute("placeholder", "47");
  await page.getByRole("button", { name: /计费扩展选项/ }).click();
  await page.getByRole("button", { name: "新增区间", exact: true }).click();
  const segment = page.locator(".custom-billing-segment");
  const all = segment.getByRole("switch", { name: "区间 1 全部动物按自定义收费", exact: true });
  await expect(all).not.toBeChecked();
  await expect(segment.getByPlaceholder("每日数量")).toBeVisible();
  await all.check();
  await expect(segment.getByPlaceholder("每日数量")).toHaveCount(0);
  await expect(segment).toContainText("当天全部实际结余");
  await all.uncheck();
  await expect(segment.getByPlaceholder("每日数量")).toHaveValue("");
  await all.check();
  await segment.getByPlaceholder("收费单价").fill("3");
  await segment.getByLabel("收费说明", { exact: true }).fill("全部按每日实际结余");
  await segment.screenshot({ path: testInfo.outputPath("custom-all-pricing.png") });
  await selectQuantityPaperAttachment(page);
  await page.getByRole("button", { name: "保存统计表", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("结余 47 只 · 47 笼");
  const savedResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/quantity-sheets") && response.request().method() === "POST",
  );
  await confirm.getByRole("button", { name: "确认保存", exact: true }).click();
  const response = await savedResponse;
  expect(response.status()).toBe(201);
  const { item } = await response.json();
  generatedSheetId = item.id;
  expect(item.rows[0]).toMatchObject({ animalCount: 47, cageCount: 47 });
  expect(item.customBillingSegments[0]).toMatchObject({ quantityMode: "all", quantity: null, unitPrice: 3 });
  await expect(page.getByRole("status").filter({ hasText: "统计表已保存" })).toBeVisible();
  const read = await page.request.get(`/api/quantity-sheets/${item.id}`);
  expect((await read.json()).item.customBillingSegments).toEqual(item.customBillingSegments);
  const overlap = await page.request.put(`/api/quantity-sheets/${item.id}`, {
    data: {
      expectedUpdatedAt: item.updatedAt,
      sheet: {
        ...item,
        customBillingSegments: [
          ...item.customBillingSegments,
          { ...item.customBillingSegments[0], id: "overlap", quantityMode: "fixed", quantity: 1 },
        ],
      },
    },
  });
  expect(overlap.status()).toBe(400);
  expect((await overlap.json()).error).toContain("区间不能与其他自定义收费区间重叠");
  const afterRejectedSave = await page.request.get(`/api/quantity-sheets/${item.id}`);
  expect((await afterRejectedSave.json()).item.customBillingSegments).toEqual(item.customBillingSegments);
  const audits = await page.request.get("/api/audit-events?limit=100&offset=0");
  const { items: auditItems } = await audits.json();
  expect(
    auditItems
      .filter((event: { entityId: string; action: string }) => event.entityId === item.id)
      .map((event: { action: string }) => event.action)
      .sort(),
  ).toEqual(["quantity_sheet.created", "quantity_sheet.paper_attachment_saved"]);
  await openSavedQuantitySheets(page);
  await page
    .getByRole("row", { name: /E2E-ALL-CUSTOM/ })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(page.getByRole("switch", { name: "区间 1 全部动物按自定义收费", exact: true })).toBeChecked();
  await expect(page.getByLabel("第 1 行结余笼数", { exact: true })).toHaveValue("47");
  await expect(page.getByPlaceholder("每日数量")).toHaveCount(0);
});
