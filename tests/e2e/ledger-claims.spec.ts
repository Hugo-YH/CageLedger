import { execFileSync } from "node:child_process";
import type { Locator } from "@playwright/test";
import {
  ensureTestInfrastructure,
  expect,
  openBillingNavigation,
  quantityPaperPhoto,
  seedTestInfrastructure,
  test,
  uploadWorkflowSettlementScan,
} from "./fixtures";

const month = new Date().toISOString().slice(0, 7);
const zeroSheetId = "sheet-e2e-zero";
const paidSheetId = "sheet-e2e-paid";
const revertSheetIds = ["sheet-e2e-revert-1", "sheet-e2e-revert-2"];
const lateSheetId = "sheet-e2e-late";
const reregisterSheetId = "sheet-e2e-reregister";
const lockSheetIds = ["sheet-e2e-lock-1", "sheet-e2e-lock-2", "sheet-e2e-lock-sent"];

async function expectAlignedFields(modal: Locator) {
  const row = modal.locator(".workflow-reimbursement-row").first();
  await expect(row).toBeVisible();
  await expect
    .poll(() =>
      row.evaluate((node) => {
        const fields = Array.from(
          node.querySelectorAll(
            '.ant-select, [data-ui="mobile-field-trigger"], .workflow-reimbursement-number .ant-input, .ant-input-number',
          ),
        );
        const boxes = fields.map((field) => field.getBoundingClientRect());
        const stacked = node.getBoundingClientRect().width <= 480;
        return boxes.map(({ height, top }) => [height - boxes[0].height, stacked ? 0 : top - boxes[0].top]);
      }),
    )
    .toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
}

test.afterEach(async ({ page }) => {
  await page.request.delete(`/api/quantity-sheets/${zeroSheetId}`).catch(() => {});
  await page.request.delete(`/api/quantity-sheets/${paidSheetId}`).catch(() => {});
  for (const id of revertSheetIds) await page.request.delete(`/api/quantity-sheets/${id}`).catch(() => {});
  await page.request.delete(`/api/quantity-sheets/${lateSheetId}`).catch(() => {});
  await page.request.delete(`/api/quantity-sheets/${reregisterSheetId}`).catch(() => {});
  for (const id of lockSheetIds) await page.request.delete(`/api/quantity-sheets/${id}`).catch(() => {});
});

test("单据跟踪展示以结算流程为主线的面板", async ({ page }) => {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();

  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();
  const help = page.getByRole("button", { name: "单据跟踪说明", exact: true });
  await help.click();
  await expect(page.getByText(/饲养费与技术服务费分别出单，共用流程/)).toBeVisible();
  await help.press("Escape");
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("columnheader", { name: /结算月份/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /IACUC/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /办理进度/ })).toHaveCount(0);
  const table = page.locator(".reimbursement-table");
  const headers = table.getByRole("columnheader");
  expect((await headers.allInnerTexts()).slice(-3)).toEqual(["登记人员", "状态", "操作"]);
  const selectionSlider = table.getByRole("slider", { name: "调整选择列宽" });
  const widths = () =>
    headers.evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)));
  const widthsBefore = await widths();
  await selectionSlider.press("ArrowRight");
  await expect.poll(widths).toEqual([widthsBefore[0] + 16, ...widthsBefore.slice(1)]);
  const trackingGeometry = await table.evaluate((element) => {
    const content = element.querySelector<HTMLElement>(".ant-table-header, .ant-table-content");
    const actionsHeader = element.querySelector<HTMLElement>("th.ant-table-cell-fix-end:last-child");
    return {
      contentRight: Math.round(content?.getBoundingClientRect().right ?? 0),
      headerRight: Math.round(actionsHeader?.getBoundingClientRect().right ?? 0),
      wrapperRight: Math.round(element.getBoundingClientRect().right),
      pageOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  expect(trackingGeometry.headerRight).toBe(trackingGeometry.contentRight);
  expect(trackingGeometry.wrapperRight).toBe(trackingGeometry.contentRight);
  expect(trackingGeometry.pageOverflows).toBe(false);
  await table.locator(".ant-table-body, .ant-table-content").evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await table.getByRole("button", { name: "筛选登记人员", exact: true }).click({ trial: true });
  await table.getByRole("button", { name: "状态，点击切换排序", exact: true }).click();
  await expect(table.getByRole("columnheader", { name: /状态/ })).toHaveAttribute("aria-sort", "ascending");
});

test("单据跟踪展示 IACUC/登记人员并支持筛选和撤回已发起", async ({ page }) => {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  // The page is reloaded once below, after both workflows have been created.
  await seedTestInfrastructure(page.request);

  for (const [index, id] of revertSheetIds.entries()) {
    const pi = `E2E 台账负责人 ${index + 1}`;
    const saved = await page.request.post("/api/quantity-sheets", {
      data: {
        sheet: {
          id,
          month,
          roomId: "room-e2e-8014",
          roomName: "8014",
          manager: "系统管理员",
          iacuc: `E2E-LEDGER-00${index + 1}`,
          project: `台账项目 ${index + 1}`,
          pi,
          owner: "E2E 实验负责人",
          funding: `E2E-FUND-LEDGER-${index + 1}`,
          billingUnit: "cage_day",
          animalDetailEnabled: false,
          initialAnimalCount: 0,
          initialCageCount: 15,
          pageCount: 1,
          rows: [{ id: `${id}-row-1`, date: `${month}-01`, cageCount: 15 }],
        },
      },
    });
    await expect(saved).toBeOK();
    const generated = await page.request.post("/api/billing-statements/generate-by-pi", {
      data: { pi, month, sourceType: "quantity_sheet", status: "draft", persist: true, initiate: true },
    });
    expect(generated.ok()).toBeTruthy();
  }

  await page.reload();
  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();

  const row = page.getByRole("row", { name: /E2E 台账负责人 1/ });
  await expect(row.getByRole("button", { name: "登记", exact: true })).toBeEnabled();
  await expect(row.getByRole("cell", { name: "E2E-LEDGER-001", exact: true })).toBeVisible();
  await expect(row).toContainText("系统管理员");

  await page.setViewportSize({ width: 760, height: 900 });
  await expect(page.getByRole("article").filter({ hasText: "E2E 台账负责人 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "筛选办理进度" })).toHaveCount(0);
  const filterArchive = page.getByRole("button", { name: "筛选状态", exact: true });
  await expect(filterArchive).toHaveCSS("height", "44px");
  expect((await filterArchive.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);

  await filterArchive.click();
  const drawer = page.getByRole("dialog", { name: "筛选状态", exact: true });
  await expect(drawer.getByRole("button", { name: "状态，点击切换排序" })).toBeVisible();
  await drawer.locator(".adm-check-list").getByText("未归档", { exact: true }).click();
  await drawer.getByRole("button", { name: "应用（1）" }).click();
  await expect(drawer).toBeHidden();
  await page.setViewportSize({ width: 1349, height: 797 });
  await expect(page.getByLabel("已应用筛选")).toContainText("状态：未归档");
  await expect(row).toBeVisible();
  await expect(page.getByRole("row", { name: /E2E 台账负责人 2/ })).toBeVisible();
  await filterArchive.click();
  const filterPanel = page.getByRole("group", { name: "筛选状态选项", exact: true });
  await filterPanel.getByRole("button", { name: "清空", exact: true }).click();
  await filterPanel.getByRole("button", { name: "完成", exact: true }).click();

  await row.getByRole("button", { name: "撤回", exact: true }).click();
  const revokeModal = page.getByRole("dialog").filter({ hasText: "撤回结算流程" });
  await revokeModal.getByLabel("撤回原因").fill("测试撤回已发起流程");
  // Ant's prepare phase can look stable before the actual entry transform starts.
  await expect(revokeModal).not.toHaveClass(/ant-zoom-(?:appear|enter)/);
  await revokeModal.getByRole("button", { name: "确认撤回" }).click();
  // 退回已生成后该流程不再出现在单据跟踪（已生成阶段由结算管理处理）
  await expect(page.getByRole("row", { name: /E2E 台账负责人 1/ })).toHaveCount(0, { timeout: 10_000 });
  const remaining = page.getByRole("row", { name: /E2E 台账负责人 2/ });
  await expect(remaining.getByRole("button", { name: "登记", exact: true })).toBeEnabled();
});

test("已登记流程可补录报销单并更新状态标签", async ({ page }) => {
  test.setTimeout(100_000);
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);

  const pi = "E2E 补录报销单负责人";
  await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id: lateSheetId,
        month,
        roomId: "room-e2e-8014",
        roomName: "8014",
        manager: "系统管理员",
        iacuc: "E2E-LATE-001",
        project: "补录报销单项目",
        pi,
        owner: "E2E 实验负责人",
        funding: "E2E-FUND-LATE",
        billingUnit: "cage_day",
        animalDetailEnabled: false,
        initialAnimalCount: 0,
        initialCageCount: 15,
        pageCount: 1,
        rows: [{ id: `${lateSheetId}-row-1`, date: `${month}-01`, cageCount: 15 }],
      },
    },
  });
  const generated = await page.request.post("/api/billing-statements/generate-by-pi", {
    data: { pi, month, sourceType: "quantity_sheet", status: "draft", persist: true, initiate: true },
  });
  expect(generated.ok()).toBeTruthy();

  await page.reload();
  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(pi) });
  await expect(row).toContainText("未归档");
  await row.getByRole("button", { name: "登记" }).click();
  const modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  const uploadButton = modal.getByRole("button", { name: "上传饲养费结算单扫描件" });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), uploadButton.press("Enter")]);
  await picker.setFiles([]);
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });
  await expect(row).toContainText("结算单 已交回", { timeout: 10_000 });
  await expect(row).toContainText("报销单 未交回");

  await row.getByRole("button", { name: "查看", exact: true }).click();
  const detailForRecording = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  await detailForRecording.getByRole("button", { name: "补录报销单" }).click();
  const recording = page.getByRole("dialog").filter({ hasText: "补录报销单" }).first();
  const removeReimbursementForm = recording.getByRole("button", { name: "删除第 1 行报销单" });
  await expect(removeReimbursementForm).toBeVisible();
  await expect(removeReimbursementForm).toHaveCSS("height", "32px");
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 1180, height: 820 },
    { width: 760, height: 900 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(recording).toBeVisible();
    await expectAlignedFields(recording);
    await expect(recording.locator("input[capture]")).toHaveCount(0);
    await expect(recording.getByText("拍照上传")).toHaveCount(0);
    await expect(recording.getByText("或拖拽单个文件到这里")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
      .toBe(true);
  }
  await removeReimbursementForm.focus();
  await page.keyboard.press("Enter");
  await expect(removeReimbursementForm).toHaveCount(0);
  await recording.getByRole("button", { name: "添加报销单号" }).click();
  await recording.locator('input[placeholder="报销单号"]').first().fill("BX-LATE-001");
  await recording.locator('input[placeholder="金额（元）"]').first().fill("120");
  await recording
    .getByText("或拖拽单个文件到这里", { exact: true })
    .drop({ files: quantityPaperPhoto("补录报销单.png") });
  await expect(recording.getByText("补录报销单.pdf", { exact: true })).toBeVisible();
  await recording.getByRole("button", { name: "保存补录" }).click();
  await expect(recording).toHaveCount(0, { timeout: 10_000 });
  await expect(row).toContainText("报销单 已交回", { timeout: 10_000 });

  await row.getByRole("button", { name: "查看", exact: true }).click();
  const detail = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  await expect(detail).toContainText("报销单 已交回");
  await expect(detail).toContainText("BX-LATE-001");
  const receipt = detail.getByRole("link").filter({ hasText: "补录报销单.pdf" });
  await expect(receipt).toHaveCount(1);
  await expect(receipt).toBeVisible();
  const download = await page.request.get((await receipt.getAttribute("href"))!);
  expect(download.ok()).toBeTruthy();
  expect((await download.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(detail).toContainText("补录报销单");
  await expect(detail).toContainText("发起结算流程");
  await detail.getByRole("button", { name: "管理扫描件" }).click();
  const manager = page.getByRole("dialog", { name: /管理扫描件/ });
  const scans = manager.getByRole("group", { name: "报销单扫描件" });
  await scans.getByRole("button", { name: "删除补录报销单.pdf" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(scans.getByRole("link")).toHaveCount(0);
  await scans.getByText("或拖拽单个文件到这里").drop({ files: quantityPaperPhoto("更正.png") });
  const replacement = scans.getByRole("link");
  await expect(replacement).toBeVisible();
  const href = await replacement.getAttribute("href");
  await manager.getByRole("button", { name: "完成", exact: true }).click();
  await expect(manager).toBeHidden();
  await expect(receipt).toHaveCount(0);
  await expect(detail.locator(`a[href="${href}"]`)).toBeVisible();
  await expect(detail).toContainText("BX-LATE-001");
  await detail.getByRole("button", { name: "管理扫描件" }).click();
  await scans.getByRole("button", { name: /^删除/ }).click();
  const lock = await page.request.post("/api/billing-workflows/advance", {
    data: { workflowId: (await generated.json()).workflow.id, toStatus: "statement_locked", note: "锁定结算流程" },
  });
  await expect(lock).toBeOK();
  const conflict = page.waitForResponse(
    (res) => res.request().method() === "DELETE" && res.url().includes("/attachments/"),
  );
  await page.getByRole("button", { name: "确认删除" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(manager.getByRole("alert")).toContainText("已锁定");
  await expect(manager.getByRole("button", { name: /^(上传|删除)/ })).toHaveCount(0);
  await manager.getByRole("button", { name: "完成", exact: true }).click();
  await expect(detail.getByRole("button", { name: "管理扫描件" })).toHaveCount(0);
  await expect(await page.request.get(href!)).toBeOK();
  await detail.locator(".ant-modal-close").click();
});

test("改回已发起后重新登记，时间轴保留两次交回记录", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);

  const pi = `E2E 重新登记负责人 ${Date.now()}`;
  const monthLabel = `${month.replace("-", "年")}月`;
  const settlementName = `${pi}课题组-实验动物饲养费核算汇总表-${monthLabel}.pdf`;
  const reimbursementName = `${pi}课题组-日常报销单-${monthLabel}-72.75元.pdf`;
  const settlementScan = execFileSync(process.execPath, [
    "scripts/run_python.mjs",
    "-c",
    "import sys; from PIL import Image; Image.new('RGB', (40, 60), 'lavender').save(sys.stdout.buffer, 'JPEG')",
  ]);
  const reimbursementScan = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7xUAAAAASUVORK5CYII=",
    "base64",
  );
  async function dismissSuccessNotice() {
    const notice = page.locator(".ant-notification-notice-success").filter({ hasText: pi });
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "关闭通知", exact: true }).click();
    await expect(notice).toBeHidden();
  }
  await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id: reregisterSheetId,
        month,
        roomId: "room-e2e-8014",
        roomName: "8014",
        manager: "系统管理员",
        iacuc: "E2E-RE-001",
        project: "重新登记项目",
        pi,
        owner: "E2E 实验负责人",
        funding: "E2E-FUND-RE",
        billingUnit: "cage_day",
        animalDetailEnabled: false,
        initialAnimalCount: 0,
        initialCageCount: 15,
        pageCount: 1,
        rows: [{ id: `${reregisterSheetId}-row-1`, date: `${month}-01`, cageCount: 15 }],
      },
    },
  });
  const generated = await page.request.post("/api/billing-statements/generate-by-pi", {
    data: { pi, month, sourceType: "quantity_sheet", status: "draft", persist: true, initiate: true },
  });
  expect(generated.ok()).toBeTruthy();

  await page.reload();
  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(pi) });
  await expect(row).toContainText("未归档");

  // 第一次交回登记：只交回结算单
  const register = row.getByRole("button", { name: "登记", exact: true });
  await register.click();
  let modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  const scanHelp = modal.getByRole("button", { name: "饲养费结算单扫描件上传说明", exact: true });
  const scanHelpText = page.getByText("支持 PDF、JPEG、PNG，单个附件不超过 30 MiB。图片上传后会转换为 PDF。", {
    exact: true,
  });
  await expect(modal.getByText("饲养费结算单扫描件（选填）", { exact: true })).toBeVisible();
  await expect(scanHelpText).toBeHidden();
  await scanHelp.press("Enter");
  await expect(scanHelpText).toBeVisible();
  await scanHelp.press("Escape");
  await expect(scanHelpText).toBeHidden();
  await expect(modal).toBeVisible();
  await scanHelp.click();
  await expect(scanHelpText).toBeVisible();
  await scanHelp.press("Escape");
  const dropTarget = modal.getByText("或拖拽单个文件到这里", { exact: true });
  await expect(modal.locator("input[capture]")).toHaveCount(0);
  await expect(modal.getByText("拍照上传")).toHaveCount(0);
  const photo = { name: "settlement-scan.jpg", mimeType: "image/jpeg", buffer: settlementScan };
  await dropTarget.drop({ files: [photo, quantityPaperPhoto("另一张.png")] });
  await expect(modal.getByText("每次只能上传一个扫描件，请选择一个文件。")).toBeVisible();
  await dropTarget.drop({ files: photo });
  await expect(modal.getByText("每次只能上传一个扫描件，请选择一个文件。")).toBeHidden();
  await expect(modal.getByText(settlementName, { exact: true })).toBeVisible();
  await dismissSuccessNotice();
  await dropTarget.drop({ files: photo });
  const sameName = modal.getByRole("link", { name: settlementName });
  await expect(sameName).toHaveCount(2);
  await dismissSuccessNotice();
  const firstUrl = await sameName.first().getAttribute("href");
  const secondUrl = await sameName.last().getAttribute("href");
  expect(firstUrl).not.toBe(secondUrl);
  await modal.getByRole("button", { name: /^删除.*第 1 份/ }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(sameName).toHaveCount(1);
  await expect(sameName).toHaveAttribute("href", secondUrl!);
  expect((await page.request.get(firstUrl!)).status()).toBe(404);
  await dismissSuccessNotice();
  await modal.getByRole("button", { name: /取\s*消/ }).click();
  await expect(modal).toHaveCount(0);
  await register.click();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  await expect(modal.getByText(settlementName, { exact: true })).toBeVisible();
  const reimbursementToggle = modal.getByRole("switch", { name: "报销单", exact: true });
  await reimbursementToggle.click();
  await expectAlignedFields(modal);
  await modal.getByPlaceholder("报销单号", { exact: true }).fill("BX-RE-001");
  await expect(modal.getByText("报销单扫描件（选填）", { exact: true })).toBeVisible();
  await reimbursementToggle.click();
  await expect(modal.getByText("报销单扫描件（选填）", { exact: true })).toBeHidden();
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });
  await expect(row).toContainText("结算单 已交回", { timeout: 10_000 });
  await dismissSuccessNotice();

  // 撤回已登记流程
  await row.getByRole("button", { name: "撤回", exact: true }).click();
  const revokeModal = page.getByRole("dialog").filter({ hasText: "撤回结算流程" });
  await expect(revokeModal.getByRole("button", { name: "确认撤回" })).toBeDisabled();
  await revokeModal.getByLabel("撤回原因").fill("发现登记信息有误");
  await revokeModal.getByRole("button", { name: "确认撤回" }).click();
  await expect(register).toBeEnabled({ timeout: 10_000 });
  await expect(revokeModal).toHaveCount(0);
  // The notice overlays row actions; hovering it also pauses automatic dismissal.
  await dismissSuccessNotice();

  // 第二次交回登记：撤回后回填上次结算单交回状态，本次补交回报销单
  await register.click();
  modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
  await expect(modal.getByRole("switch", { name: "饲养费结算单" })).toBeChecked();
  await expect(modal.getByText(settlementName, { exact: true })).toBeVisible();
  await modal.getByRole("switch", { name: "报销单" }).click();
  await modal.getByLabel("饲养费结算单备注").fill("结算单已由项目组交回");
  await modal.getByLabel("报销单备注").fill("报销单材料齐全");
  await modal.locator('input[placeholder="报销单号"]').first().fill("BX-RE-001");
  await modal.locator('input[placeholder="金额（元）"]').first().fill("60.25");
  await modal.getByRole("button", { name: "添加报销单号" }).click();
  await modal.locator('input[placeholder="报销单号"]').last().fill("BX-RE-002");
  await modal.locator('input[placeholder="金额（元）"]').last().fill("12.50");
  await modal.getByRole("button", { name: "上传报销单扫描件", exact: true }).drop({
    files: { name: "reimbursement-scan.png", mimeType: "image/png", buffer: reimbursementScan },
  });
  await expect(modal.getByText(reimbursementName, { exact: true })).toBeVisible();
  await dismissSuccessNotice();
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });
  await expect(row).toContainText("报销单 已交回", { timeout: 10_000 });
  await dismissSuccessNotice();

  // 主时间轴只保留生效环节，历史记录默认折叠
  await row.getByRole("button", { name: "查看", exact: true }).click();
  const detail = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  await expect(detail.getByText("结算单/报销单交回")).toHaveCount(1);
  await expect(detail).toContainText("BX-RE-001");
  await expect(detail).toContainText("备注：结算单已由项目组交回");
  await expect(detail).toContainText("备注：报销单材料齐全");
  for (const fileName of [settlementName, reimbursementName]) {
    const link = detail.getByRole("link").filter({ hasText: fileName });
    await expect(link).toHaveAttribute("href", /\/api\/billing-workflows\/attachments\//);
    const download = await page.request.get((await link.getAttribute("href"))!);
    expect(download.ok()).toBeTruthy();
    expect(download.headers()["content-type"]).toBe("application/pdf");
    expect(download.headers()["content-disposition"]).toContain(`filename*=UTF-8''${encodeURIComponent(fileName)}`);
    const pages = execFileSync(
      process.execPath,
      [
        "scripts/run_python.mjs",
        "-c",
        "import io, sys; from pypdf import PdfReader; print(len(PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))",
      ],
      { input: await download.body(), encoding: "utf8" },
    );
    expect(pages.trim()).toBe("1");
  }
  const history = detail.getByText("历史修改（2 条）");
  await expect(history).toBeVisible();
  await history.click();
  await expect(detail.getByText("结算单/报销单交回")).toHaveCount(2);
  await expect(detail.locator(".workflow-timeline")).toHaveCount(1);
  await expect(detail.getByText("撤回", { exact: true })).toBeVisible();
  await expect(detail).toContainText("撤回原因：发现登记信息有误");

  const attachments = detail.getByRole("region", { name: "附件", exact: true });
  const scanLinks = attachments.getByRole("link");
  await expect(scanLinks).toHaveCount(2);
  for (const narrow of [false, true]) {
    if (narrow) await page.setViewportSize({ width: 390, height: 844 });
    const heading = await attachments.getByRole("heading", { name: "附件", exact: true }).boundingBox();
    const filenames = await scanLinks.evaluateAll((links) =>
      links.map((link) => {
        const icon = link.querySelector("svg")!.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(link.lastElementChild!);
        const lines = Array.from(text.getClientRects()).filter((line) => line.width > 0);
        return {
          iconLeft: icon.left,
          labelLeft: lines[0].left,
          lineLefts: lines.map((line) => line.left),
          right: Math.max(...lines.map((line) => line.right)),
          viewportRight: Math.min(link.closest("section")!.getBoundingClientRect().right, window.innerWidth),
        };
      }),
    );
    for (const filename of filenames) {
      expect(Math.abs(filename.iconLeft - heading!.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(filename.labelLeft - filenames[0].labelLeft)).toBeLessThanOrEqual(1);
      expect(Math.max(...filename.lineLefts) - Math.min(...filename.lineLefts)).toBeLessThanOrEqual(1);
      expect(filename.right).toBeLessThanOrEqual(filename.viewportRight + 1);
      if (narrow) expect(filename.lineLefts.length).toBeGreaterThan(1);
    }
  }
  await detail.locator(".ant-modal-close").click();
});

test("零元登记隐藏报销单开关，正数登记可同时交回两类单据且无需扫描件", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);

  for (const [id, pi, cageCount] of [
    [zeroSheetId, "E2E 零元结算负责人", 0],
    [paidSheetId, "E2E 正数结算负责人", 15],
  ] as const) {
    await page.request.post("/api/quantity-sheets", {
      data: {
        sheet: {
          id,
          month,
          roomId: "room-e2e-8014",
          roomName: "8014",
          manager: "系统管理员",
          iacuc: `E2E-ZERO-${id.slice(-4)}`,
          project: `交回登记项目 ${pi}`,
          pi,
          owner: "E2E 实验负责人",
          funding: `E2E-FUND-${id.slice(-4)}`,
          billingUnit: "cage_day",
          animalDetailEnabled: false,
          initialAnimalCount: 0,
          initialCageCount: cageCount,
          pageCount: 1,
          rows: [{ id: `${id}-row-1`, date: `${month}-01`, cageCount }],
        },
      },
    });
  }

  for (const pi of ["E2E 零元结算负责人", "E2E 正数结算负责人"]) {
    const generated = await page.request.post("/api/billing-statements/generate-by-pi", {
      data: { pi, month, sourceType: "quantity_sheet", status: "draft", persist: true, initiate: true },
    });
    expect(generated.ok()).toBeTruthy();
  }

  await page.reload();
  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();

  const zeroRow = page.getByRole("row", { name: /E2E 零元结算负责人/ });
  await expect(zeroRow).toContainText("无需报销");
  await zeroRow.getByRole("button", { name: "登记" }).click();
  const zeroModal = page.getByRole("dialog").filter({ hasText: "E2E 零元结算负责人" });
  await expect(zeroModal.locator(".ant-modal-title")).toContainText("交回登记");
  await expect(zeroModal.locator(".ant-switch")).toHaveCount(1);
  await expect(zeroModal.locator(".ant-switch").first()).toHaveAttribute("aria-checked", "false");
  await expect(zeroModal.locator('input[placeholder*="无需交费"]')).toHaveCount(0);
  await expect(zeroModal.getByText("报销单", { exact: true })).toHaveCount(0);
  await zeroModal.getByRole("button", { name: "保存登记" }).click();
  await expect(zeroModal.getByText("请确认已交回饲养费结算单")).toBeVisible();
  await zeroModal.getByRole("switch", { name: "饲养费结算单" }).click();
  await zeroModal.getByRole("button", { name: "保存登记" }).click();
  await expect(zeroModal).toHaveCount(0);
  await expect(zeroRow.getByText("报销单", { exact: false })).toHaveCount(0);
  await expect(zeroRow.getByRole("button", { name: "补录" })).toHaveCount(0);
  await zeroRow.getByRole("button", { name: "查看", exact: true }).click();
  const zeroDetail = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  await expect(zeroDetail.getByText("报销单", { exact: false })).toHaveCount(0);
  await expect(zeroDetail.getByText("报销单号", { exact: false })).toHaveCount(0);
  await zeroDetail.locator(".ant-modal-close").click();

  const paidRow = page.getByRole("row", { name: /E2E 正数结算负责人/ });
  await expect(paidRow).toContainText("未登记");
  await paidRow.getByRole("button", { name: "登记" }).click();
  const paidModal = page.getByRole("dialog").filter({ hasText: "E2E 正数结算负责人" });
  await expect(paidModal.locator(".ant-modal-title")).toContainText("交回登记");
  await expect(paidModal.locator(".ant-switch")).toHaveCount(2);
  await paidModal.getByRole("switch", { name: "饲养费结算单" }).click();
  await paidModal.getByRole("switch", { name: "报销单", exact: true }).click();
  await paidModal.getByPlaceholder("报销单号", { exact: true }).fill("BX-PAID-NO-SCANS");
  await expect(paidModal.locator("label.ant-form-item-required").filter({ hasText: "扫描件" })).toHaveCount(0);
  await paidModal.getByRole("button", { name: "保存登记" }).click();
  await expect(paidModal).toHaveCount(0);
  await expect(paidRow).toContainText("结算单 已交回");
  await expect(paidRow).toContainText("报销单 已交回");
});

test("已登记流程支持锁定、批量锁定与解锁，并可组合筛选单据交回和归档", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);

  const registeredPis = ["E2E 归档负责人 1", "E2E 归档负责人 2"];
  const sentPi = "E2E 待登记筛选负责人";
  const pis = [...registeredPis, sentPi];
  for (const [index, id] of lockSheetIds.entries()) {
    const pi = pis[index];
    await page.request.post("/api/quantity-sheets", {
      data: {
        sheet: {
          id,
          month,
          roomId: "room-e2e-8014",
          roomName: "8014",
          manager: "系统管理员",
          iacuc: `E2E-LOCK-00${index + 1}`,
          project: `归档项目 ${index + 1}`,
          pi,
          owner: "E2E 实验负责人",
          funding: `E2E-FUND-LOCK-${index + 1}`,
          billingUnit: "cage_day",
          animalDetailEnabled: false,
          initialAnimalCount: 0,
          initialCageCount: 15,
          pageCount: 1,
          rows: [{ id: `${id}-row-1`, date: `${month}-01`, cageCount: 15 }],
        },
      },
    });
    const generated = await page.request.post("/api/billing-statements/generate-by-pi", {
      data: { pi, month, sourceType: "quantity_sheet", status: "draft", persist: true, initiate: true },
    });
    expect(generated.ok()).toBeTruthy();
  }

  await page.reload();
  await openBillingNavigation(page);
  await page.getByRole("menuitem", { name: /单据跟踪/ }).click();
  await expect(page.getByRole("heading", { name: "单据跟踪", exact: true })).toBeVisible();

  // 两条流程先保存交回登记（只交回结算单）
  for (const pi of registeredPis) {
    const row = page.getByRole("row", { name: new RegExp(pi) });
    await expect(row).toContainText("未归档");
    await row.getByRole("button", { name: "登记" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
    await modal.getByRole("switch", { name: "饲养费结算单" }).click();
    await uploadWorkflowSettlementScan(modal);
    await modal.getByRole("button", { name: "保存登记" }).click();
    await expect(modal).toHaveCount(0, { timeout: 10_000 });
    await expect(row).toContainText("结算单 已交回", { timeout: 10_000 });
  }

  async function filterWorkflow(column: "状态" | "结算单" | "报销单", value?: string) {
    const button = page.getByRole("button", { name: `筛选${column}`, exact: true });
    const panel = page.getByRole("group", { name: `筛选${column}选项`, exact: true });
    await button.click();
    if (value) await panel.getByRole("checkbox", { name: new RegExp(`^${value}`) }).check();
    else await panel.getByRole("button", { name: "清空", exact: true }).click();
    await panel.getByRole("button", { name: "完成", exact: true }).click();
    await expect(button).toHaveAttribute("aria-pressed", String(Boolean(value)));
  }

  const sentRow = page.getByRole("row", { name: new RegExp(sentPi) });
  await expect(sentRow.getByRole("button", { name: "登记", exact: true })).toBeEnabled();
  await filterWorkflow("结算单", "已交回");
  await expect(sentRow).toHaveCount(0);
  await filterWorkflow("报销单", "未交回");
  await expect(page.getByRole("row").filter({ hasText: "E2E 归档负责人" })).toHaveCount(2);
  await filterWorkflow("报销单");
  await expect(sentRow).toHaveCount(0);

  // 全选批量锁定
  await page.locator("thead").getByLabel("全选当前页可锁定的结算流程").click();
  await expect(
    page.getByRole("group", { name: "结算流程批量操作", exact: true }).getByText(/已选 [1-9]\d* 项/),
  ).toBeVisible();
  const batchRefreshes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === "/api/billing-workflows") {
      batchRefreshes.push(request.url());
    }
  });
  await page.getByRole("button", { name: "批量锁定" }).click();
  await page.locator(".ant-popconfirm").getByRole("button", { name: "批量锁定", exact: true }).click();
  await expect(page.getByText(/已锁定 \d+ 条结算流程/)).toBeVisible({ timeout: 10_000 });
  for (const pi of registeredPis) {
    const row = page.getByRole("row", { name: new RegExp(pi) });
    await expect(row.getByRole("cell", { name: "已归档", exact: true })).toBeVisible({ timeout: 10_000 });
  }
  expect(batchRefreshes).toHaveLength(1);

  // 已归档流程不允许撤回，可解锁回到已登记
  const lockedRow = page.getByRole("row", { name: new RegExp(registeredPis[0]) });
  const archivedRow = page.getByRole("row", { name: new RegExp(registeredPis[1]) });
  await expect(lockedRow.getByRole("button", { name: "撤回" })).toHaveCount(0);
  await lockedRow.getByRole("button", { name: "解锁" }).click();
  await page.locator(".ant-popconfirm").getByRole("button", { name: "解锁", exact: true }).click();
  await expect(lockedRow.getByRole("cell", { name: "未归档", exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(lockedRow.getByRole("button", { name: "查看", exact: true })).toBeEnabled();
  await expect(lockedRow.getByRole("button", { name: "登记", exact: true })).toHaveCount(0);
  for (const [title, value] of [
    ["结算单", "已交回"],
    ["报销单", "未交回"],
  ]) {
    const index = await page
      .getByRole("columnheader", { name: new RegExp(title) })
      .evaluate((header: HTMLTableCellElement) => header.cellIndex);
    await expect(lockedRow.locator("td").nth(index)).toContainText(value);
  }
  await expect(archivedRow.getByRole("cell", { name: "已归档", exact: true })).toBeVisible();
  // The confirm button leaves the pointer over the success stack, pausing its auto-dismiss.
  await page.mouse.move(0, 0);
  await expect(page.locator(".ant-notification-notice-success")).toHaveCount(0, { timeout: 10_000 });
  await page.screenshot({ path: test.info().outputPath("workflow-return-columns.png"), animations: "disabled" });

  await lockedRow.getByRole("button", { name: "查看", exact: true }).click();
  const detail = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  const history = detail.getByText(/历史修改（2 条）/);
  await expect(history).toBeVisible();
  await history.click();
  await expect(detail.getByText("解锁", { exact: true })).toBeVisible();
  await expect(detail.getByText("说明：锁定结算流程", { exact: true })).toHaveCount(0);
  await expect(detail.getByText("说明：解锁结算流程", { exact: true })).toHaveCount(0);
  await expect(detail.getByText("撤回原因：撤回，退回已发起", { exact: true })).toHaveCount(0);
  await expect(detail.getByText(/说明：按 PI 合表发起/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();

  await filterWorkflow("状态", "未归档");
  await expect(archivedRow).toHaveCount(0);
  await expect(sentRow).toHaveCount(0);
  await expect(lockedRow).toContainText("结算单 已交回");
  await filterWorkflow("结算单");
  await expect(sentRow.getByRole("button", { name: "登记", exact: true })).toBeEnabled();
  await expect(archivedRow).toHaveCount(0);
  await expect(page.getByRole("button", { name: "筛选状态", exact: true })).toHaveAttribute("aria-pressed", "true");
});
