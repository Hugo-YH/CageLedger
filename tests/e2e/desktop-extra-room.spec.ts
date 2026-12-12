import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import type { SessionUser } from "../../src/contracts/session";
import type { RoomWorkspace } from "../../src/contracts/infrastructure";
import {
  chooseCageRoom,
  expect,
  openNavigationEntry,
  openQuantityEntry,
  selectQuantityPaperAttachment,
  test,
} from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";

const roomId = "ms-coverage-room";
const roomName = "珠江新城小鼠饲养间";

async function loginRoomOperator(page: Page) {
  // prepareCoverage checks the ephemeral database identity before creating any fixture.
  await prepareCoverage(page, "staff");
  const session = await page.request.get("/api/auth/me");
  await expect(session).toBeOK();
  const { user } = (await session.json()) as { user: SessionUser };
  expect(user).toMatchObject({ role: "room_admin", roomIds: [roomId], active: true });
  expect(user.billingLockAllowed).toBeFalsy();
  expect((await page.request.get("/api/users")).status()).toBe(403);
  return user;
}

async function clickAndSave(page: Page, path: string, label: string) {
  const [response] = await Promise.all([
    page.waitForResponse((result) => new URL(result.url()).pathname === path && result.request().method() === "POST"),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  expect(response.ok(), path + " " + response.status()).toBe(true);
  return response;
}

async function capture(page: Page, info: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("flow-room-" + name + ".png"), animations: "disabled" });
}

async function selectOption(page: Page, label: string, text: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.locator(".ant-select-dropdown:visible").getByText(text, { exact: true }).click();
}

async function filterSupplier(page: Page, supplier: string) {
  await page.getByRole("button", { name: "筛选购买单位", exact: true }).click();
  const panel = page.getByRole("group", { name: "筛选购买单位选项", exact: true });
  await panel.getByRole("searchbox").fill(supplier);
  const match = panel.getByRole("checkbox", { name: supplier });
  await match.click();
  await expect(match).toBeChecked();
  await panel.getByRole("button", { name: "完成", exact: true }).click();
}

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.describe("desktop ordinary room operator", () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test.beforeEach(async ({ page }) => {
      test.setTimeout(120_000);
      page.setDefaultTimeout(15_000);
    });

    test("records a signed quantity sheet and an itemized service as the signed-in operator", async ({
      page,
    }, info) => {
      const user = await loginRoomOperator(page);
      const iacuc = "E2E-ROOM-" + randomUUID().slice(0, 8).toUpperCase();
      const pi = "房间登记演示负责人";
      const quantityPath = "/api/quantity-sheets";
      const servicePath = "/api/technical-services/sheets";
      const writes: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST" && [quantityPath, servicePath].includes(path)) writes.push(path);
      });
      await page.goto("/app");
      await openQuantityEntry(page);
      await selectOption(page, "房间号", roomName);
      await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill(iacuc);
      await page.locator("form").getByLabel("项目负责人", { exact: true }).fill(pi);
      await page.getByLabel("第 1 行结余笼数", { exact: true }).fill("5");
      await selectQuantityPaperAttachment(page);
      await page.getByRole("button", { name: "保存统计表", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "确认保存数量统计表", exact: true })).toBeVisible();
      await capture(page, info, "quantity");
      expect(writes).toEqual([]);
      const created = await clickAndSave(page, quantityPath, "确认保存");
      expect(created.status()).toBe(201);
      const { item: sheet } = await created.json();
      const quantity = quantityPath + "/" + sheet.id;
      try {
        await expect(page.getByRole("status").filter({ hasText: "统计表已保存" })).toBeVisible();
        const detail = await page.request.get(quantity);
        await expect(detail).toBeOK();
        const { item } = await detail.json();
        expect(item).toMatchObject({ iacuc, pi, roomId, manager: user.displayName, updatedAt: sheet.updatedAt });
        expect(item.rows[0].cageCount).toBe(5);
        const attachment = await page.request.get(quantity + "/paper-attachment");
        await expect(attachment).toBeOK();
        // Even a single photographed sheet is stored and served as a PDF.
        expect(item.paperAttachment.sheetId).toBe(sheet.id);
        expect(attachment.headers()["content-type"]).toContain("application/pdf");
        const pages = execFileSync(
          process.execPath,
          [
            "scripts/run_python.mjs",
            "-c",
            "import io, sys; from pypdf import PdfReader; print(len(PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))",
          ],
          { input: await attachment.body(), encoding: "utf8" },
        );
        expect(pages.trim()).toBe("1");
        expect(writes).toEqual([quantityPath]);
      } finally {
        await expect(await page.request.delete(quantity, { data: { expectedUpdatedAt: sheet.updatedAt } })).toBeOK();
      }

      await openNavigationEntry(page, "技术服务费管理", "录入技术服务明细");
      await page.locator("#service-month").fill("2026-10");
      await page.locator("#service-iacuc").fill("Z2099107");
      await page.locator("#service-iacuc").blur();
      await expect(page.getByRole("region", { name: "IACUC项目信息", exact: true })).toContainText("演示课题组8");
      await page.locator("#service-item").click();
      await page.locator("#service-item").fill("大动物滴眼");
      await page.locator(".ant-select-dropdown:visible").getByText("大动物滴眼", { exact: true }).click();
      const day = page.getByLabel("服务日期 1", { exact: true });
      await day.fill("2026-10-04");
      await day.press("Enter");
      await page.getByLabel("计费数量 1", { exact: true }).fill("2");
      await expect(page.getByRole("region", { name: "技术服务费用核对", exact: true })).toContainText("60.00元");
      await capture(page, info, "service");
      const saved = await clickAndSave(page, servicePath, "保存技术服务明细");
      const { item: service } = await saved.json();
      const serviceUrl = servicePath + "/" + service.id;
      try {
        await expect(page.getByRole("status").filter({ hasText: "技术服务明细已保存" })).toBeVisible();
        const read = await page.request.get(serviceUrl);
        await expect(read).toBeOK();
        expect((await read.json()).item).toMatchObject({
          createdBy: user.id,
          manager: user.displayName,
          iacuc: "Z2099107",
          month: "2026-10",
          serviceDayCount: 1,
          totalQuantity: 2,
          totalAmount: 60,
          updatedAt: service.updatedAt,
        });
        expect(writes).toEqual([quantityPath, servicePath]);
      } finally {
        await expect(
          await page.request.delete(serviceUrl, { data: { expectedUpdatedAt: service.updatedAt } }),
        ).toBeOK();
      }
    });

    test("moves one occupancy inside the authorized room with its original version", async ({ page }, info) => {
      await loginRoomOperator(page);
      const fromSlotId = "ms-coverage-1-2";
      const toSlotId = "ms-coverage-2-3";
      const id = "room-move-" + randomUUID();
      const movePath = "/api/occupancies/" + id + "/move";
      const readRoom = async () => {
        const result = await page.request.get("/api/infrastructure/rooms/" + roomId + "?view=cages");
        await expect(result).toBeOK();
        return (await result.json()) as RoomWorkspace;
      };
      const initial = await readRoom();
      for (const slotId of [fromSlotId, toSlotId])
        expect(initial.slots.find((slot) => slot.id === slotId)?.status).toBe("empty");
      const seeded = await page.request.post("/api/occupancies", {
        data: {
          item: {
            id,
            slotId: fromSlotId,
            cageCode: roomName + "-01-B1",
            status: "active",
            iacuc: "Z2099108",
            project: "演示项目 9",
            pi: "演示课题组9",
            owner: "演示人员",
            animalCount: 3,
            species: "mouse",
            strainStandard: "ICR",
            startDate: "2026-01-01",
            endDate: "2099-01-01",
            notes: "移动核对",
          },
        },
      });
      await expect(seeded).toBeOK();
      try {
        const original = (await readRoom()).occupancies.find((entry) => entry.id === id);
        expect(original?.updatedAt).toBeTruthy();
        const writes: unknown[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).pathname === movePath && request.method() === "POST")
            writes.push(request.postDataJSON());
        });
        await page.goto("/app");
        await page.getByRole("menuitem", { name: /笼位管理/ }).click();
        await chooseCageRoom(page, roomName);
        const map = page.getByRole("region", { name: "房间笼架布局" });
        await map.getByRole("button", { name: /^小鼠 01 号笼架/ }).click();
        const source = map.getByRole("button", { name: new RegExp(roomName + "-01-B1") });
        const target = map.getByRole("button", { name: new RegExp(roomName + "-01-C2") });
        await expect(source).toHaveAttribute("draggable", "true");
        await source.dragTo(target);
        await expect(page.getByRole("dialog", { name: "移动笼位", exact: true })).toBeVisible();
        await capture(page, info, "move");
        expect(writes).toEqual([]);
        const moved = await clickAndSave(page, movePath, "确认移动");
        expect(writes).toEqual([{ fromSlotId, toSlotId, expectedUpdatedAt: original?.updatedAt }]);
        await expect(source).toHaveAttribute("data-cage-status", "empty");
        await expect(target).toHaveAttribute("data-cage-status", "active");
        const after = await readRoom();
        expect(after.occupancies.filter((entry) => entry.id === id)).toMatchObject([
          {
            id,
            slotId: toSlotId,
            iacuc: "Z2099108",
            animalCount: 3,
            notes: "移动核对",
            cageCode: roomName + "-01-C2",
            updatedAt: (await moved.json()).item.updatedAt,
          },
        ]);
      } finally {
        await expect(await page.request.delete("/api/occupancies/" + id)).toBeOK();
      }
    });

    test("saves and submits a complete inspection, then opens the persisted record", async ({ page }, info) => {
      const user = await loginRoomOperator(page);
      await page.goto("/app");
      await openNavigationEntry(page, "动物管理", "动物巡检");
      await selectOption(page, "设施", "珠江新城设施");
      await selectOption(page, "饲养间", roomName);
      const module = page.locator('.inspection-module-card[data-module="basicAssessment"]');
      const fill = module.getByRole("button", { name: "全部正常", exact: true });
      await expect(fill.first()).toBeEnabled();
      const sections = await fill.count();
      expect(sections).toBeGreaterThan(0);
      for (let index = 0; index < sections; index++) await fill.nth(index).click();
      const path = "/api/animal-inspections";
      const saved = await clickAndSave(page, path, "保存草稿");
      const { item } = await saved.json();
      const answers = saved.request().postDataJSON().answers;
      expect(answers.length).toBeGreaterThan(sections);
      expect(answers.every((answer: { outcome: string }) => answer.outcome === "normal")).toBe(true);
      await expect(page.getByRole("button", { name: "提交巡检", exact: true })).toBeEnabled();
      const detailUrl = path + "/" + item.id;
      const submitted = await clickAndSave(page, detailUrl + "/submit", "提交巡检");
      expect(submitted.request().postDataJSON()).toEqual({ expectedUpdatedAt: item.updatedAt });
      await expect(page.getByRole("status").filter({ hasText: "巡检已提交" })).toBeVisible();
      await openNavigationEntry(page, "动物管理", "巡检记录");
      const row = page.locator('.ant-table-row[data-row-key="' + item.id + '"]');
      const [read] = await Promise.all([
        page.waitForResponse((result) => result.url().endsWith(detailUrl + "?view=display")),
        row.getByRole("button", { name: "详情", exact: true }).click(),
      ]);
      expect(read.ok()).toBe(true);
      const display = await read.json();
      expect(display.item).toMatchObject({ status: "submitted", roomId, createdBy: user.id });
      expect(display.answers).toHaveLength(answers.length);
      await expect(page.getByRole("dialog").filter({ hasText: roomName })).toBeVisible();
      await capture(page, info, "inspection");
    });

    test("confirms actual receipt and verifies the shared record in the reception list", async ({ page }, info) => {
      await loginRoomOperator(page);
      const id = "R" + Date.now();
      const supplier = "核对单位" + id;
      const batchPath = "/api/intake-batches";
      const created = await page.request.post(batchPath, {
        data: {
          item: {
            id,
            batchNo: id,
            supplier,
            iacuc: "Z2099110",
            intakePurpose: "direct_sampling",
            pi: "演示课题组11",
            owner: "演示人员",
            intakeDate: "2026-10-30",
            status: "pending_receipt",
            quantity: 3,
            species: "mouse",
            finalCardCount: 0,
            receipts: [],
          },
        },
      });
      await expect(created).toBeOK();
      const { item } = await created.json();
      try {
        await page.goto("/app");
        await openNavigationEntry(page, "笼卡管理", "待接收批次");
        await filterSupplier(page, supplier);
        await page.getByRole("checkbox", { name: "选择 " + id, exact: true }).check();
        await page.getByRole("button", { name: "标记已接收", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "确认实际接收日期", exact: true });
        const date = dialog.getByLabel(id + " 实际接收日期", { exact: true });
        await expect(date).toHaveValue("2026-10-30");
        await date.fill("2026-11-01");
        await date.press("Enter");
        await capture(page, info, "receipt");
        const confirmed = await clickAndSave(page, batchPath + "/confirm-receipt", "确认已接收");
        expect(confirmed.request().postDataJSON()).toMatchObject({
          ids: [id],
          actualReceiptDates: { [id]: "2026-11-01" },
          expectedVersions: { [id]: item.updatedAt },
        });
        expect((await confirmed.json()).receipts).toHaveLength(1);
        await expect(dialog).toBeHidden();
        await openNavigationEntry(page, "接收管理", "接收列表");
        await filterSupplier(page, supplier);
        const region = page.getByRole("region", { name: "接收批次列表" });
        const row = region.locator("tr", { hasText: id });
        await expect(row).toContainText("2026-11-01");
        await expect(row).not.toContainText("原记录，待确认");
        const detail = await page.request.get(batchPath + "/" + id);
        await expect(detail).toBeOK();
        const received = (await detail.json()).item;
        expect(received.intakeDate).toBe("2026-10-30");
        expect(received.receipts).toHaveLength(1);
        await capture(page, info, "reception");
      } finally {
        await expect(await page.request.delete(batchPath + "/" + id)).toBeOK();
      }
    });
  });
}
