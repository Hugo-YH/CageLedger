import { readFile } from "node:fs/promises";
import {
  ensureTestInfrastructure,
  expect,
  openNavigationEntry,
  openQuantityEntry,
  openSavedQuantitySheets,
  openWorkflowCenter,
  test,
} from "./fixtures";

const photo = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAABQAAAAoCAIAAABxU02MAAAAJElEQVR4nO3LMQEAAAgDILV/59nBV/jpJHU15ynLsizLsvw+L/3pA02VPl1RAAAAAElFTkSuQmCC",
    "base64",
  ),
});

test("quantity entry opens help popovers and accepts paper file drops", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await openQuantityEntry(page);

  const basicHelp = page.getByRole("button", { name: "基础信息说明", exact: true });
  const basicCopy = page.getByText("月份和房间决定计费口径", { exact: true });
  await expect(basicHelp).toBeVisible();
  await expect(basicCopy).toBeHidden();
  await basicHelp.hover();
  await expect(basicCopy).toBeVisible();

  const uploadHelp = page.getByRole("button", { name: "纸质数量统计表上传说明", exact: true });
  const uploadCopy = page.getByText(/选填。支持 PDF、JPEG、PNG/);
  await expect(uploadCopy).toBeHidden();
  await uploadHelp.press("Enter");
  await expect(uploadCopy).toBeVisible();
  await uploadHelp.press("Escape");
  await expect(uploadCopy).toBeHidden();

  const dropTarget = page.getByRole("button", { name: "点击或拖拽上传纸质数量统计表", exact: true });
  async function dropFiles(names: string[]) {
    const dataTransfer = await page.evaluateHandle((fileNames) => {
      const transfer = new DataTransfer();
      for (const name of fileNames) transfer.items.add(new File(["paper"], name));
      return transfer;
    }, names);
    await dropTarget.dispatchEvent("drop", { dataTransfer });
    await dataTransfer.dispose();
  }

  await dropFiles(["page-2.png", "page-1.pdf"]);
  const pending = page.getByRole("list", { name: "待保存的纸质附件" }).getByRole("listitem");
  await expect(pending).toHaveText([/page-2\.png/, /page-1\.pdf/]);

  await dropFiles(["page-3.jpg", "invalid.txt"]);
  await expect(page.getByText("请选择非空的 PDF、JPEG 或 PNG 文件。", { exact: true })).toBeVisible();
  await expect(pending).toHaveText([/page-2\.png/, /page-1\.pdf/]);
});

test("paper sheets download by sheet and PI month, and issuance prevents changing the source", async ({ page }) => {
  test.setTimeout(60_000);
  const month = "2026-11";
  const iacuc = "Z2026126";
  const pi = "纸质表验证负责人";
  const firstName = `${pi}课题组 ${iacuc}-数量统计表（2026年11月）8014 E2E 房间管理员.pdf`;
  const secondName = `${pi}课题组 ${iacuc}-数量统计表（2026年11月）8015 测试管理员.pdf`;
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-05T12:00:00Z"));
  await page.goto("/app");
  await ensureTestInfrastructure(page);
  const secondRoom = await page.request.post("/api/rooms", {
    data: {
      item: { id: "room-paper-8015", name: "8015", roomManager: "测试管理员", defaultBillingItem: "mouse_standard" },
    },
  });
  expect(secondRoom.ok(), await secondRoom.text()).toBe(true);

  await openQuantityEntry(page);
  await page.getByRole("combobox", { name: "房间号", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible").getByText("8014", { exact: true }).click();
  await page.getByRole("combobox", { name: "IACUC 编号", exact: true }).fill(iacuc);
  await page.locator("form").getByLabel("项目负责人", { exact: true }).fill(pi);
  await page.getByLabel("第 1 行结余笼数", { exact: true }).fill("6");
  await page.locator('input[type="file"][multiple]').setInputFiles([photo("page-1.png"), photo("page-2.png")]);
  await expect(page.getByRole("list", { name: "待保存的纸质附件" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "保存统计表", exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith("/api/quantity-sheets") && response.request().method() === "POST",
    ),
    page
      .getByRole("dialog", { name: "确认保存数量统计表", exact: true })
      .getByRole("button", { name: "确认保存", exact: true })
      .click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(201);
  const { item } = await saved.json();
  expect(item.paperAttachment).toMatchObject({ sheetId: item.id, fileName: firstName });

  const secondSheet = {
    id: "paper-test-room-8015",
    month,
    iacuc,
    pi,
    roomId: "room-paper-8015",
    roomName: "8015",
    rows: [{ date: "2026-11-01", cageCount: 4 }],
  };
  const second = await page.request.post("/api/quantity-sheets", {
    multipart: { payload: JSON.stringify({ sheet: secondSheet }), file: photo("other-room.png") },
  });
  expect(second.status(), await second.text()).toBe(201);

  await openSavedQuantitySheets(page);
  const firstRow = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "8014", exact: true }) })
    .filter({ hasText: iacuc });
  await firstRow.getByRole("button", { name: "预览", exact: true }).click();
  const preview = page.getByRole("dialog");
  const [pdf] = await Promise.all([
    page.waitForEvent("download"),
    preview.getByRole("button", { name: "下载纸质附件", exact: true }).click(),
  ]);
  expect(pdf.suggestedFilename()).toBe(firstName);
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe("%PDF-");
  await page.keyboard.press("Escape");
  for (const message of ["纸质附件已开始下载", "数量统计表已保存"]) {
    await page
      .getByRole("status")
      .filter({ hasText: message })
      .getByRole("button", { name: "关闭通知", exact: true })
      .click();
  }

  await openNavigationEntry(page, "结算管理", "结算列表");
  const candidate = page.getByRole("row").filter({ hasText: pi });
  const [archive] = await Promise.all([
    page.waitForEvent("download"),
    candidate.getByRole("button", { name: "下载纸质附件", exact: true }).click(),
  ]);
  const zipped = await readFile(await archive.path());
  expect(archive.suggestedFilename()).toBe(`${pi}课题组-数量统计表（2026年11月）.zip`);
  for (const name of [firstName, secondName]) expect(zipped.includes(Buffer.from(name))).toBe(true);

  const issued = await page.request.post("/api/billing-statements/generate-by-pi", {
    data: { pi, month, sourceType: "quantity_sheet", persist: true, initiate: true },
  });
  expect(issued.ok(), await issued.text()).toBe(true);
  const { workflow } = await issued.json();

  await page.reload();
  await openSavedQuantitySheets(page);
  await expect(firstRow.getByText("结算锁定", { exact: true })).toBeVisible();
  await expect(firstRow.getByRole("button", { name: "编辑", exact: true })).toBeDisabled();
  await expect(firstRow.getByRole("button", { name: "预览", exact: true })).toBeEnabled();
  const replace = () =>
    page.request.put(`/api/quantity-sheets/${item.id}`, {
      multipart: {
        payload: JSON.stringify({ sheet: item, expectedUpdatedAt: item.updatedAt }),
        file: photo("replacement.png"),
      },
    });
  expect((await replace()).status()).toBe(409);
  expect((await page.request.delete(`/api/quantity-sheets/${item.id}`)).status()).toBe(409);
  const mirrored = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        ...secondSheet,
        id: "paper-lock-transfer-source",
        pi: "其他项目负责人",
        iacuc: "Z2026127",
        rows: [{ date: "2026-11-01", cageCount: 3, removedCount: 1, removedType: "转出", transferOutToIacuc: iacuc }],
      },
    },
  });
  expect(mirrored.status(), await mirrored.text()).toBe(409);
  expect((await page.request.get("/api/quantity-sheets/paper-lock-transfer-source")).status()).toBe(404);

  const registered = await page.request.post("/api/billing-workflows/advance", {
    data: { workflowId: workflow.id, toStatus: "statement_archived", registration: { signedStatementReturned: true } },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  await page.reload();
  await openWorkflowCenter(page);
  await page.getByRole("row").filter({ hasText: pi }).getByRole("button", { name: "查看", exact: true }).click();
  const workflowDetail = page.getByRole("dialog").filter({ hasText: "结算流程详情" });
  for (const name of [firstName, secondName])
    await expect(workflowDetail.getByText(name, { exact: true })).toBeVisible();
  await expect(workflowDetail.getByRole("button", { name: "下载纸质附件", exact: true })).toHaveCount(0);

  const returned = await page.request.post("/api/billing-workflows/advance", {
    data: { workflowId: workflow.id, toStatus: "statement_sent", note: "撤回登记以补传纸质统计表" },
  });
  expect(returned.ok(), await returned.text()).toBe(true);
  const withdrawn = await page.request.post("/api/billing-workflows/advance", {
    data: { workflowId: workflow.id, toStatus: "statement_generated", note: "补传纸质数量统计表" },
  });
  expect(withdrawn.ok(), await withdrawn.text()).toBe(true);
  const replaced = await replace();
  expect(replaced.ok(), await replaced.text()).toBe(true);
  expect((await replaced.json()).item).toMatchObject({
    lockedForSettlement: false,
    paperAttachment: { fileName: firstName },
  });
});
