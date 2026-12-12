import { execFileSync } from "node:child_process";
import {
  ensureTestInfrastructure,
  expect,
  openBillingNavigation,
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
  await expect(page.getByRole("columnheader", { name: /登记人员/ })).toBeVisible();
  const progressHeader = page.getByRole("columnheader", { name: /办理进度/ });
  await expect(progressHeader).toBeVisible();
  expect(await progressHeader.evaluate((header) => header.nextElementSibling?.textContent)).toContain("归档");
  const table = page.locator(".reimbursement-table");
  const selectionSlider = table.getByRole("slider", { name: "调整选择列宽" });
  const widthsBefore = await table
    .locator(".ant-table-thead > tr > th:not(.app-table-flex-spacer)")
    .evaluateAll((headers) => headers.map((header) => Math.round(header.getBoundingClientRect().width)));
  await selectionSlider.press("ArrowRight");
  const widthsAfter = await table
    .locator(".ant-table-thead > tr > th:not(.app-table-flex-spacer)")
    .evaluateAll((headers) => headers.map((header) => Math.round(header.getBoundingClientRect().width)));
  expect(widthsAfter[0]).toBe(widthsBefore[0] + 16);
  expect(widthsAfter.slice(1)).toEqual(widthsBefore.slice(1));
  const trackingGeometry = await table.evaluate((element) => {
    const content = element.querySelector<HTMLElement>(".ant-table-content");
    const actionsHeader = element.querySelector<HTMLElement>("th.ant-table-cell-fix-end");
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
});

test("单据跟踪展示 IACUC/登记人员并支持筛选和撤回已发起", async ({ page }) => {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
  await ensureTestInfrastructure(page);

  for (const [index, id] of revertSheetIds.entries()) {
    const pi = `E2E 台账负责人 ${index + 1}`;
    await page.request.post("/api/quantity-sheets", {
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
  await expect(row).toContainText("已发起");
  await expect(row).toContainText("E2E-LEDGER-001");
  await expect(row).toContainText("系统管理员");

  await page.setViewportSize({ width: 760, height: 900 });
  const sortProgress = page.getByRole("button", { name: "办理进度，点击切换排序", exact: true });
  const filterProgress = page.getByRole("button", { name: "筛选办理进度", exact: true });
  const filterArchive = page.getByRole("button", { name: "筛选归档", exact: true });
  await expect(sortProgress).toHaveCSS("height", "44px");
  for (const filter of [filterProgress, filterArchive]) {
    await expect(filter).toHaveCSS("height", "44px");
    await expect(filter).toHaveCSS("width", "44px");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);

  await page.locator(".reimbursement-table .ant-table-content").evaluate((table) => {
    table.scrollLeft = table.scrollWidth;
  });
  await filterProgress.click();
  const filterPanel = page.getByRole("group", { name: "筛选办理进度选项", exact: true });
  await expect(filterPanel).toBeVisible();
  await filterPanel
    .locator("label")
    .filter({ hasText: /已发起/ })
    .click();
  await filterPanel.getByRole("button", { name: "完成", exact: true }).click();
  await expect(page.getByRole("row", { name: /E2E 台账负责人 1/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /E2E 台账负责人 2/ })).toBeVisible();
  await filterProgress.click();
  await filterPanel.getByRole("button", { name: "清空", exact: true }).click();
  await filterPanel.getByRole("button", { name: "完成", exact: true }).click();

  const firstWorkflowRow = page.getByRole("row", { name: /E2E 台账负责人 1/ });
  await firstWorkflowRow.getByRole("button", { name: "撤回", exact: true }).click();
  const revokeModal = page.getByRole("dialog").filter({ hasText: "撤回结算流程" });
  await revokeModal.getByLabel("撤回原因").fill("测试撤回已发起流程");
  // Ant's prepare phase can look stable before the actual entry transform starts.
  await expect(revokeModal).not.toHaveClass(/ant-zoom-(?:appear|enter)/);
  await revokeModal.getByRole("button", { name: "确认撤回" }).click();
  // 退回已生成后该流程不再出现在单据跟踪（已生成阶段由结算管理处理）
  await expect(page.getByRole("row", { name: /E2E 台账负责人 1/ })).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole("row", { name: /E2E 台账负责人 2/ })).toContainText("已发起");
});

test("已登记流程可补录报销单并更新状态标签", async ({ page }) => {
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
  await expect(row).toContainText("已发起");
  await row.getByRole("button", { name: "登记" }).click();
  const modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  await expect(modal.locator('button:has-text("上传扫描件")')).toBeVisible();
  await uploadWorkflowSettlementScan(modal);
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
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(recording).toBeVisible();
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
  await recording.getByRole("button", { name: "保存补录" }).click();
  await expect(recording).toHaveCount(0, { timeout: 10_000 });
  await expect(row).toContainText("报销单 已交回", { timeout: 10_000 });

  await row.getByRole("button", { name: "查看", exact: true }).click();
  const detail = page.getByRole("dialog").filter({ hasText: "结算流程详情" }).first();
  await expect(detail).toContainText("报销单 已交回");
  await expect(detail).toContainText("BX-LATE-001");
  await expect(detail).toContainText("补录报销单");
  await expect(detail).toContainText("发起结算流程");
  await detail.locator(".ant-modal-close").click();
});

test("改回已发起后重新登记，时间轴保留两次交回记录", async ({ page }) => {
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
  await expect(row).toContainText("已发起");

  // 第一次交回登记：只交回结算单
  await row.getByRole("button", { name: "登记" }).click();
  let modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  const scanHelp = modal.getByRole("button", { name: "饲养费结算单扫描件上传说明", exact: true });
  const scanHelpText = page.getByText("支持 PDF、JPEG、PNG，单个附件不超过 30 MiB。图片上传后会转换为 PDF。", {
    exact: true,
  });
  await expect(modal.locator("label.ant-form-item-required").filter({ hasText: "饲养费结算单扫描件" })).toBeVisible();
  await expect(scanHelpText).toBeHidden();
  await scanHelp.press("Enter");
  await expect(scanHelpText).toBeVisible();
  await scanHelp.press("Escape");
  await expect(scanHelpText).toBeHidden();
  await expect(modal).toBeVisible();
  await scanHelp.click();
  await expect(scanHelpText).toBeVisible();
  await scanHelp.press("Escape");
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal.getByText("请上传饲养费结算单扫描件", { exact: true })).toBeVisible();
  await expect(
    modal.getByRole("button", { name: /饲养费结算单扫描件/ }).filter({ hasText: "上传扫描件" }),
  ).toBeFocused();
  await modal.locator('input[type="file"]').setInputFiles({
    name: "settlement-scan.jpg",
    mimeType: "image/jpeg",
    buffer: settlementScan,
  });
  await expect(modal.getByText(settlementName, { exact: true })).toBeVisible();
  await dismissSuccessNotice();
  await modal.getByRole("button", { name: /取\s*消/ }).click();
  await expect(modal).toHaveCount(0);
  await row.getByRole("button", { name: "登记" }).click();
  await modal.getByRole("switch", { name: "饲养费结算单" }).click();
  await expect(modal.getByText(settlementName, { exact: true })).toBeVisible();
  const reimbursementToggle = modal.getByRole("switch", { name: "报销单", exact: true });
  await reimbursementToggle.click();
  await modal.getByPlaceholder("报销单号", { exact: true }).fill("BX-RE-001");
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal.getByText("请上传报销单扫描件", { exact: true })).toBeVisible();
  await reimbursementToggle.click();
  await expect(modal.getByText("请上传报销单扫描件", { exact: true })).toBeHidden();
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
  await expect(row).toContainText("已发起", { timeout: 10_000 });
  await expect(revokeModal).toHaveCount(0);
  // The notice overlays row actions; hovering it also pauses automatic dismissal.
  await dismissSuccessNotice();

  // 第二次交回登记：撤回后回填上次结算单交回状态，本次补交回报销单
  await row.getByRole("button", { name: "登记" }).click();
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
  await modal.getByRole("button", { name: "保存登记" }).click();
  await expect(modal.getByText("请上传报销单扫描件", { exact: true })).toBeVisible();
  await expect(modal.getByRole("button", { name: /报销单扫描件/ }).filter({ hasText: "上传扫描件" })).toBeFocused();
  await modal.locator('input[type="file"]').last().setInputFiles({
    name: "reimbursement-scan.png",
    mimeType: "image/png",
    buffer: reimbursementScan,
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

test("结算金额为 0 的交回登记不显示报销单开关", async ({ page }) => {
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
  await expect(zeroRow).toContainText("已发起");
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
  await uploadWorkflowSettlementScan(zeroModal);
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
  await expect(paidRow).toContainText("已发起");
  await paidRow.getByRole("button", { name: "登记" }).click();
  const paidModal = page.getByRole("dialog").filter({ hasText: "E2E 正数结算负责人" });
  await expect(paidModal.locator(".ant-modal-title")).toContainText("交回登记");
  await expect(paidModal.locator(".ant-switch")).toHaveCount(2);
  await paidModal.getByRole("button", { name: "取消" }).click();
});

test("已登记流程支持锁定、批量锁定与解锁，并可组合筛选办理进度和归档", async ({ page }) => {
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
    await expect(row).toContainText("已发起");
    await row.getByRole("button", { name: "登记" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "交回登记" }).first();
    await modal.getByRole("switch", { name: "饲养费结算单" }).click();
    await uploadWorkflowSettlementScan(modal);
    await modal.getByRole("button", { name: "保存登记" }).click();
    await expect(modal).toHaveCount(0, { timeout: 10_000 });
    await expect(row).toContainText("结算单 已交回", { timeout: 10_000 });
  }

  async function filterWorkflow(column: "办理进度" | "归档" | "结算单" | "报销单", value?: string) {
    const button = page.getByRole("button", { name: `筛选${column}`, exact: true });
    const panel = page.getByRole("group", { name: `筛选${column}选项`, exact: true });
    await page.locator(".reimbursement-table .ant-table-content").evaluate((table) => {
      table.scrollLeft = table.scrollWidth;
    });
    await button.click();
    if (value) await panel.getByRole("checkbox", { name: new RegExp(`^${value}`) }).check();
    else await panel.getByRole("button", { name: "清空", exact: true }).click();
    await panel.getByRole("button", { name: "完成", exact: true }).click();
    await expect(button).toHaveAttribute("aria-pressed", String(Boolean(value)));
  }

  const sentRow = page.getByRole("row", { name: new RegExp(sentPi) });
  await expect(sentRow.getByRole("cell", { name: "已发起", exact: true })).toBeVisible();
  await filterWorkflow("结算单", "已交回");
  await expect(sentRow).toHaveCount(0);
  await filterWorkflow("报销单", "未交回");
  await expect(page.getByRole("row").filter({ hasText: "E2E 归档负责人" })).toHaveCount(2);
  await filterWorkflow("结算单");
  await filterWorkflow("报销单");
  await expect(sentRow).toHaveCount(1);
  await filterWorkflow("办理进度", "已登记");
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
  const progressIndex = await page
    .getByRole("columnheader", { name: /办理进度/ })
    .evaluate((header: HTMLTableCellElement) => header.cellIndex);
  const registeredProgress = lockedRow.locator("td").nth(progressIndex);
  await expect(registeredProgress).toHaveText("已登记");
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

  await filterWorkflow("归档", "未归档");
  await expect(archivedRow).toHaveCount(0);
  await expect(sentRow).toHaveCount(0);
  await expect(lockedRow).toContainText("结算单 已交回");
  await filterWorkflow("办理进度");
  await expect(sentRow.getByRole("cell", { name: "已发起", exact: true })).toBeVisible();
  await expect(archivedRow).toHaveCount(0);
  await expect(page.getByRole("button", { name: "筛选归档", exact: true })).toHaveAttribute("aria-pressed", "true");
});
