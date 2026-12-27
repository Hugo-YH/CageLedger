import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  seedTestInfrastructure,
  expect,
  openNavigationEntry,
  openQuantityEntry,
  openSavedQuantitySheets,
  openWorkflowCenter,
  quantityPaperPhoto as photo,
  test,
} from "./fixtures";

function zipEntries(path: string): Array<{ name: string; pdf: boolean; sha256: string }> {
  const output = execFileSync(
    process.execPath,
    [
      "scripts/run_python.mjs",
      "-c",
      [
        "import hashlib, json, sys",
        "from zipfile import ZipFile",
        "with ZipFile(sys.argv[1]) as archive:",
        "    entries = []",
        "    for entry in archive.infolist():",
        "        if not entry.is_dir():",
        "            content = archive.read(entry)",
        "            entries.append(dict(name=entry.filename, pdf=content.startswith(b'%PDF-'),",
        "                                sha256=hashlib.sha256(content).hexdigest()))",
        "    print(json.dumps(entries))",
      ].join("\n"),
      path,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(output);
}

function zipPdfEntries(path: string): string[] {
  return zipEntries(path)
    .map(({ name, pdf }) => {
      expect(pdf, name).toBe(true);
      return name;
    })
    .sort();
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function pdfPageCount(path: string): number {
  return Number(
    execFileSync(
      process.execPath,
      [
        "scripts/run_python.mjs",
        "-c",
        "import sys; from pypdf import PdfReader; print(len(PdfReader(sys.argv[1]).pages))",
        path,
      ],
      { encoding: "utf8" },
    ),
  );
}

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
  const uploadCopy = page.getByText(/支持 PDF、JPEG、PNG/);
  await expect(page.getByRole("group", { name: "纸质数量统计表（选填）", exact: true })).toBeVisible();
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
  await expect(page.getByText("请选择非空的 PDF、JPEG、PNG、HEIC、HEIF 或 WebP 文件。", { exact: true })).toBeVisible();
  await expect(pending).toHaveText([/page-2\.png/, /page-1\.pdf/]);
});

test("downloads single and selected paper sheets and settlement bundles, and protects issued sources", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const month = "2026-11";
  const iacuc = "Z2026126";
  const pi = "纸质表验证负责人";
  const otherPi = "纸表另一项目负责人";
  const otherIacuc = "Z2026128";
  const firstName = `${pi}课题组 ${iacuc}-数量统计表（2026年11月）8014 E2E 房间管理员.pdf`;
  const secondName = `${pi}课题组 ${iacuc}-数量统计表（2026年11月）8015 测试管理员.pdf`;
  const thirdName = `${otherPi}课题组 ${otherIacuc}-数量统计表（2026年11月）8015 测试管理员.pdf`;
  const summaryName = `${pi}课题组实验动物饲养费核算汇总表 2026年11月.pdf`;
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-05T12:00:00Z"));
  await seedTestInfrastructure(page.request);
  await page.goto("/app");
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
  const dropTarget = page.getByRole("button", { name: "点击或拖拽上传纸质数量统计表", exact: true });
  await page.getByRole("button", { name: "保存统计表", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认保存数量统计表", exact: true });
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), dropTarget.click()]);
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles([
    photo("page-1.png"),
    { name: "page-2.heic", mimeType: "image/heic", buffer: await readFile("tests/fixtures/quantity-attachment.heic") },
  ]);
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
  const savedNotice = page.getByRole("status").filter({ hasText: "数量统计表已保存" });
  await expect(savedNotice).toBeVisible();
  await savedNotice.getByRole("button", { name: "关闭通知", exact: true }).click();

  const secondSheet = {
    id: "paper-test-room-8015",
    month,
    iacuc,
    pi,
    roomId: "room-paper-8015",
    roomName: "8015",
    billingUnit: item.billingUnit,
    animalDetailEnabled: item.animalDetailEnabled,
    rows: [{ date: "2026-11-01", cageCount: 4 }],
  };
  const second = await page.request.post("/api/quantity-sheets", {
    multipart: { payload: JSON.stringify({ sheet: secondSheet }), file: photo("other-room.png") },
  });
  expect(second.status(), await second.text()).toBe(201);
  const thirdSheet = { ...secondSheet, id: "paper-test-other-pi", pi: otherPi, iacuc: otherIacuc };
  const third = await page.request.post("/api/quantity-sheets", {
    multipart: { payload: JSON.stringify({ sheet: thirdSheet }), file: photo("other-pi.png") },
  });
  expect(third.status(), await third.text()).toBe(201);

  await openSavedQuantitySheets(page);
  const firstRow = page
    .getByRole("row")
    .filter({ has: page.getByText("8014", { exact: true }) })
    .filter({ hasText: iacuc });
  await firstRow.getByRole("button", { name: "预览", exact: true }).click();
  const preview = page.getByRole("dialog", { name: `${month} · ${iacuc}`, exact: true });
  const previewActions = preview.locator(".ant-modal-header").getByRole("group", { name: "数量统计表预览操作" });
  await expect(previewActions.getByRole("button", { name: "打印", exact: true })).toBeEnabled();
  await expect(previewActions.getByRole("button", { name: "导出 PDF", exact: true })).toBeEnabled();
  const [pdf] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    previewActions.getByRole("button", { name: "下载纸质附件", exact: true }).click(),
  ]);
  expect(pdf.suggestedFilename()).toBe(firstName);
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdfPageCount(await pdf.path())).toBe(2);
  await page.keyboard.press("Escape");
  await page
    .getByRole("status")
    .filter({ hasText: "纸质附件已开始下载" })
    .getByRole("button", { name: "关闭通知", exact: true })
    .click();

  const quantityActions = page.getByRole("group", { name: "已保存统计表操作", exact: true });
  const downloadAttachment = quantityActions.getByRole("button", { name: "下载附件", exact: true });
  await expect(downloadAttachment).toHaveCount(0);
  await firstRow.getByRole("checkbox").check();
  await expect(downloadAttachment).toBeEnabled();
  await page.getByRole("checkbox", { name: `选择 ${otherIacuc}`, exact: true }).check();
  const [selectedRequest, selectedArchive] = await Promise.all([
    page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/pdf-exports" && request.method() === "POST",
    ),
    page.waitForEvent("download"),
    quantityActions.getByRole("button", { name: "批量下载附件", exact: true }).click(),
  ]);
  expect(selectedRequest.postDataJSON()).toEqual({ kind: "quantity_paper_attachments", ids: [item.id, thirdSheet.id] });
  expect(selectedArchive.suggestedFilename()).toBe("数量统计表纸质附件 批量下载.zip");
  expect(zipPdfEntries(await selectedArchive.path())).toEqual([`${pi}/${firstName}`, `${otherPi}/${thirdName}`].sort());
  await page
    .getByRole("status")
    .filter({ hasText: "附件压缩包已生成" })
    .getByRole("button", { name: "关闭通知", exact: true })
    .click();

  await openNavigationEntry(page, "结算管理", "结算列表");
  const candidate = page.getByRole("row").filter({ hasText: pi });
  await expect(candidate.getByRole("button", { name: "下载纸质附件", exact: true })).toHaveCount(0);
  await candidate.getByRole("button", { name: "预览结算单", exact: true }).click();
  const settlementPreview = page.getByRole("dialog", { name: `${pi} · ${month} · 饲养费`, exact: true });
  const settlementPreviewActions = settlementPreview
    .locator(".ant-modal-header")
    .getByRole("group", { name: "结算单预览操作", exact: true });
  await expect(settlementPreviewActions.getByRole("button", { name: "打印结算单", exact: true })).toBeEnabled();
  const downloadMenu = settlementPreviewActions.getByRole("button", { name: "下载结算资料", exact: true });

  async function downloadSettlementMaterial(name: string) {
    await downloadMenu.click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name, exact: true }).click(),
    ]);
    return download;
  }

  const summary = await downloadSettlementMaterial("饲养费核算汇总表（PDF）");
  expect(summary.suggestedFilename()).toBe(summaryName);
  const summaryPath = await summary.path();
  const summaryPdf = await readFile(summaryPath);
  expect(summaryPdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdfPageCount(summaryPath)).toBeGreaterThan(0);

  const paperArchive = await downloadSettlementMaterial("纸质数量统计表附件");
  expect(paperArchive.suggestedFilename()).toBe(`${pi}课题组-数量统计表（2026年11月）.zip`);
  const paperEntries = zipEntries(await paperArchive.path());
  expect(paperEntries.map(({ name }) => name).sort()).toEqual([firstName, secondName].sort());
  expect(paperEntries.every(({ pdf }) => pdf)).toBe(true);

  const combinedArchive = await downloadSettlementMaterial("打包下载（ZIP）");
  expect(combinedArchive.suggestedFilename()).toMatch(/\.zip$/i);
  const combinedEntries = zipEntries(await combinedArchive.path());
  expect(combinedEntries.map(({ name }) => name).sort()).toEqual([firstName, secondName, summaryName].sort());
  expect(combinedEntries.every(({ pdf }) => pdf)).toBe(true);
  const expectedCombinedFiles = new Map(paperEntries.map(({ name, sha256 }) => [name, sha256]));
  expectedCombinedFiles.set(summaryName, sha256(summaryPdf));
  expect(new Map(combinedEntries.map(({ name, sha256 }) => [name, sha256]))).toEqual(expectedCombinedFiles);
  await page.keyboard.press("Escape");
  await expect(settlementPreview).toBeHidden();

  const settlementActions = page.getByRole("group", { name: "结算批量操作", exact: true });
  const settlementDownload = settlementActions.getByRole("button", { name: "下载附件", exact: true });
  await expect(settlementDownload).toHaveCount(0);
  await candidate.getByRole("checkbox").check();
  const otherCandidate = page.getByRole("row").filter({ hasText: otherPi }).getByRole("checkbox");
  await otherCandidate.check();
  await expect(settlementActions.getByRole("button", { name: "批量下载附件", exact: true })).toBeEnabled();
  await otherCandidate.uncheck();
  const [settlementRequest, settlementArchive] = await Promise.all([
    page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/pdf-exports" && request.method() === "POST",
    ),
    page.waitForEvent("download"),
    settlementDownload.click(),
  ]);
  expect(settlementRequest.postDataJSON()).toEqual({
    kind: "settlement_paper_attachments",
    items: [{ month, pi, sourceType: "quantity_sheet" }],
  });
  expect(settlementArchive.suggestedFilename()).toBe("饲养费结算资料 批量下载.zip");
  expect(zipPdfEntries(await settlementArchive.path())).toEqual(
    [firstName, secondName, summaryName].map((name) => `${pi}/${name}`).sort(),
  );

  const issued = await page.request.post("/api/billing-statements/generate-by-pi", {
    data: { pi, month, sourceType: "quantity_sheet", persist: true, initiate: true },
  });
  expect(issued.ok(), await issued.text()).toBe(true);
  const { workflow } = await issued.json();
  expect((await request.get(`/api/billing-workflows/${workflow.id}/attachments.zip`)).status()).toBe(401);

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
  const removePaper = await page.request.put(`/api/quantity-sheets/${item.id}`, {
    data: { sheet: item, expectedUpdatedAt: item.updatedAt, removePaperAttachment: true },
  });
  expect(removePaper.status()).toBe(409);
  expect((await page.request.delete(`/api/quantity-sheets/${item.id}`)).status()).toBe(409);
  const mirrored = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        ...secondSheet,
        id: "paper-lock-transfer-source",
        pi: "其他项目负责人",
        iacuc: "Z2026127",
        initialAnimalCount: 4,
        rows: [{ date: "2026-11-01", cageCount: 3, removedCount: 1, removedType: "转出", transferOutToIacuc: iacuc }],
      },
    },
  });
  expect(mirrored.status(), await mirrored.text()).toBe(409);
  expect((await page.request.get("/api/quantity-sheets/paper-lock-transfer-source")).status()).toBe(404);

  const settlementScan = {
    name: "签字结算单.pdf",
    mimeType: "application/pdf",
    buffer: await readFile(await pdf.path()),
  };
  const scans = [
    { kind: "settlement", file: settlementScan, name: settlementScan.name },
    { kind: "reimbursement", file: photo("签字报销单.png"), name: "签字报销单.pdf" },
  ];
  const expectedArchiveContents = new Map<string, string>();
  for (const { kind, file, name } of scans) {
    const uploaded = await page.request.post(`/api/billing-workflows/${workflow.id}/attachments?kind=${kind}`, {
      multipart: { file },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    expect((await uploaded.json()).item).toMatchObject({ originalName: name, mimeType: "application/pdf" });
  }

  const registered = await page.request.post("/api/billing-workflows/advance", {
    data: { workflowId: workflow.id, toStatus: "statement_archived", registration: { signedStatementReturned: true } },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  await page.reload();
  await openWorkflowCenter(page);
  await page.getByRole("row").filter({ hasText: pi }).getByRole("button", { name: "查看", exact: true }).click();
  const workflowDetail = page.getByRole("dialog").filter({ hasText: "结算流程详情" });
  for (const name of [firstName, secondName]) {
    const attachment = workflowDetail.getByRole("button", { name, exact: true });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      name === firstName ? attachment.press("Enter") : attachment.click(),
    ]);
    expect(download.suggestedFilename()).toBe(name);
    const contents = await readFile(await download.path());
    expect(contents.subarray(0, 5).toString()).toBe("%PDF-");
    expectedArchiveContents.set(name, sha256(contents));
  }
  for (const { kind, name } of scans) {
    const link = workflowDetail.getByRole("link").filter({ hasText: name });
    await expect(link).toBeVisible();
    const download = await page.request.get((await link.getAttribute("href"))!);
    expect(download.ok(), await download.text()).toBe(true);
    expect(download.headers()["content-type"]).toBe("application/pdf");
    const contents = await download.body();
    expect(contents.subarray(0, 5).toString()).toBe("%PDF-");
    if (kind === "settlement") expect(contents).toEqual(settlementScan.buffer);
    expectedArchiveContents.set(name, sha256(contents));
  }
  const [workflowArchive] = await Promise.all([
    page.waitForEvent("download"),
    workflowDetail.getByRole("button", { name: "打包下载", exact: true }).click(),
  ]);
  expect(workflowArchive.suggestedFilename()).toBe(`${pi}课题组-结算附件-2026年11月.zip`);
  const workflowArchiveEntries = zipEntries(await workflowArchive.path());
  expect(workflowArchiveEntries).toHaveLength(expectedArchiveContents.size);
  expect(new Map(workflowArchiveEntries.map(({ name, sha256 }) => [name, sha256]))).toEqual(expectedArchiveContents);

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

  await page.reload();
  await openSavedQuantitySheets(page);
  await firstRow.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByRole("dialog").getByText(firstName, { exact: true })).toBeVisible();
  const beforeSave = await page.request.get(`/api/quantity-sheets/${item.id}/paper-attachment`);
  expect(beforeSave.ok(), await beforeSave.text()).toBe(true);
  await page.getByRole("button", { name: "保存统计表", exact: true }).click();
  const [edited] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith(`/api/quantity-sheets/${item.id}`) && response.request().method() === "PUT",
    ),
    page
      .getByRole("dialog", { name: "确认保存数量统计表", exact: true })
      .getByRole("button", { name: "确认保存", exact: true })
      .click(),
  ]);
  expect(edited.ok(), await edited.text()).toBe(true);
  expect((await edited.json()).item).toMatchObject({ id: item.id, paperAttachment: { fileName: firstName } });
  const afterSave = await page.request.get(`/api/quantity-sheets/${item.id}/paper-attachment`);
  expect(afterSave.ok(), await afterSave.text()).toBe(true);
  expect(await afterSave.body()).toEqual(await beforeSave.body());

  const legacySheet = { ...secondSheet, id: "paper-test-legacy-sheet", iacuc: "Z2026129", pi: "无纸质附件历史负责人" };
  const legacySave = await page.request.post("/api/quantity-sheets", { data: { sheet: legacySheet } });
  expect(legacySave.status(), await legacySave.text()).toBe(201);
  await page.reload();
  await openSavedQuantitySheets(page);
  await page
    .getByRole("row")
    .filter({ hasText: legacySheet.iacuc })
    .getByRole("button", { name: "预览", exact: true })
    .click();
  const legacyPreview = page.getByRole("dialog", { name: `${month} · ${legacySheet.iacuc}`, exact: true });
  const legacyActions = legacyPreview.getByRole("group", { name: "数量统计表预览操作", exact: true });
  await expect(legacyActions.getByRole("button", { name: "打印", exact: true })).toBeEnabled();
  const missingPaperAction = legacyActions.getByRole("button", { name: "下载纸质附件", exact: true });
  await expect(missingPaperAction).toBeVisible();
  await expect(missingPaperAction).toBeDisabled();
  await expect(missingPaperAction).toHaveAccessibleDescription("该数量统计表未上传纸质附件。");
});
