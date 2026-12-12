import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, quantityPaperPhoto } from "./fixtures";

const roomId = "ms-coverage-room";
const roomName = "珠江新城小鼠饲养间";
const admin = { username: "admin", password: "admin123" };

export async function prepareCoverage(page: Page, role: "admin" | "staff" | "lock") {
  const health = await page.request.get("/api/health");
  expect(String((await health.json()).database)).toContain("cageledger-e2e-");
  async function post(url: string, data: Record<string, unknown>) {
    const result = await page.request.post(url, { data });
    expect(result.ok(), url + " " + (result.ok() ? "" : await result.text())).toBe(true);
  }

  await post("/api/auth/login", admin);
  const rooms = await page.request.get("/api/rooms");
  await expect(rooms).toBeOK();
  if (!(await rooms.text()).includes(roomId)) {
    await post("/api/rooms", {
      item: {
        id: roomId,
        name: roomName,
        area: "演示区",
        roomManager: "系统管理员",
        facility: "zhujiang",
        defaultSpecies: "mouse",
        defaultBillingItem: "mouse_standard",
        defaultCustomerType: "internal",
        defaultAnimalCount: 4,
      },
    });
    await post("/api/racks", {
      item: { id: "ms-coverage-rack", roomId, name: "小鼠 01 号笼架", index: 1, rows: 3, cols: 5 },
    });
    for (let row = 1; row <= 3; row++)
      for (let col = 1; col <= 5; col++) {
        await post("/api/cage-slots", {
          item: { id: "ms-coverage-" + row + "-" + col, rackId: "ms-coverage-rack", row, col, status: "empty" },
        });
      }

    // The overview opens on the last complete month.
    const now = new Date();
    const receiptDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 2)).toISOString().slice(0, 10);
    const month = receiptDate.slice(0, 7);
    const projects = Array.from({ length: 26 }, (_, index) => ({
      iacuc: "Z" + (2099100 + index),
      pi: index === 25 ? "长名称演示课题组及联合研究中心项目负责人" : "演示课题组" + (index + 1),
      project: "演示项目 " + (index + 1),
    }));
    const csv = [
      "动物伦理编号,动物实验名称,项目负责人,实验负责人,项目来源",
      ...projects.map(({ iacuc, pi, project }) => [iacuc, project, pi, "演示人员", "专项经费"].join(",")),
    ].join("\n");
    await expect(
      await page.request.post("/api/iacuc-index/upload", {
        multipart: { file: { name: "mobile.csv", mimeType: "text/csv", buffer: Buffer.from(csv) } },
      }),
    ).toBeOK();
    for (const [index, project] of projects.entries()) {
      const cageCount = index + 2;
      const sheet = {
        ...project,
        id: "ms-sheet-" + index,
        month,
        roomId,
        roomName,
        manager: "系统管理员",
        owner: "演示人员",
        funding: "专项经费",
        billingUnit: "cage_day",
        animalDetailEnabled: false,
        initialAnimalCount: 0,
        initialCageCount: cageCount,
        pageCount: 1,
        rows: [{ id: "ms-row-" + index, date: month + "-01", cageCount }],
      };
      await expect(
        await page.request.post("/api/quantity-sheets", {
          multipart: { payload: JSON.stringify({ sheet }), file: quantityPaperPhoto("数量统计表.png") },
        }),
      ).toBeOK();
      if (index < 2)
        await post("/api/billing-statements/generate-by-pi", {
          pi: project.pi,
          month,
          sourceType: "quantity_sheet",
          status: "draft",
          persist: true,
          initiate: true,
        });
      if (index >= 20) {
        await post("/api/technical-services/sheets", {
          sheet: {
            id: "ms-service-" + index,
            month,
            iacuc: project.iacuc,
            facility: "zhujiang",
            serviceId: "large_eye_drops",
            customerType: "internal",
            rows: [{ date: month + "-01", quantity: index }],
          },
        });
        const id = "ms-intake-" + index;
        await post("/api/intake-batches", {
          item: {
            id,
            batchNo: "MOBILE-" + index,
            iacuc: project.iacuc,
            supplier: "演示供应商",
            intakePurpose: "direct_sampling",
            pi: project.pi,
            owner: "演示人员",
            intakeDate: receiptDate,
            status: "pending_receipt",
            quantity: index,
            species: "mouse",
            strainRaw: "ICR",
            finalCardCount: 0,
            receipts: [],
          },
        });
        if (index % 2 === 0)
          await post("/api/intake-batches/confirm-receipt", { ids: [id], actualReceiptDates: { [id]: receiptDate } });
      }
    }
    await post("/api/feedback", {
      requestId: randomUUID(),
      title: "建议优化饲养间选择",
      kind: "bug",
      module: "反馈",
      description: "移动端展示效果复核",
      environment: {},
    });
  }
  if (role !== "admin") {
    const credentials = { username: "mobile-" + role + "-" + Date.now(), password: "e2e-mobile-password" };
    await post("/api/users", {
      ...credentials,
      displayName: "演示房间管理员",
      role: "room_admin",
      roomIds: [roomId],
      billingLockAllowed: role === "lock",
    });
    await post("/api/auth/login", credentials);
    return credentials;
  }
  return admin;
}
