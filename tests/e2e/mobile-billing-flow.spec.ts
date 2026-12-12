import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import type { BillingStatementResponse } from "../../src/contracts/billing";
import { expect, openNavigationEntry, openSavedQuantitySheets, openWorkflowCenter, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";
import { coverageProbe } from "./mobileCoverageProbe";

type Snapshot = ReturnType<typeof coverageProbe>["snap"];
type FileDigest = { name: string; sha256: string };
type Sheet = { id: string; pi: string; month: string; iacuc: string; paperAttachment: { fileName: string } };
const advance = "/api/billing-workflows/advance";
const records = (page: Page) => page.locator('[data-ui="mobile-record-list"] article');
const button = (target: Page | Locator, name: string) => target.getByRole("button", { name, exact: true });
const menuItem = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });

async function savedSheet(page: Page, index: number) {
  const id = "ms-sheet-" + index;
  const response = await page.request.get("/api/quantity-sheets/" + id);
  await expect(response).toBeOK();
  const sheet: Sheet = (await response.json()).item;
  expect(sheet).toMatchObject({
    id,
    pi: "演示课题组" + (index + 1),
    iacuc: "Z" + (2099100 + index),
    paperAttachment: { sheetId: id },
  });
  return sheet;
}

async function filterSheets(page: Page, sheets: Sheet[], snap: Snapshot, view: string) {
  await button(page, "筛选IACUC").click();
  const dialog = page.getByRole("dialog", { name: "筛选IACUC", exact: true });
  await dialog.getByPlaceholder("搜索IACUC", { exact: true }).fill(sheets[0].iacuc.slice(0, -1));
  const options = dialog.locator(".adm-check-list");
  for (const sheet of sheets) await options.getByText(sheet.iacuc, { exact: true }).click();
  const apply = button(dialog, "应用（" + sheets.length + "）");
  await expect(apply).toBeEnabled();
  await snap(view + "-filter", "筛选 " + sheets.length + " 条 IACUC");
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect(records(page)).toHaveCount(sheets.length);
  for (const sheet of sheets) await expect(records(page).filter({ hasText: sheet.pi })).toHaveCount(1);
}

async function exportFromMenu(page: Page, label: string) {
  const [request, download] = await Promise.all([
    page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/pdf-exports"),
    page.waitForEvent("download", { timeout: 60_000 }),
    menuItem(page, label).click(),
  ]);
  return { payload: request.postDataJSON(), name: download.suggestedFilename(), path: await download.path() };
}

function archiveFiles(path: string): FileDigest[] {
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
        "        if entry.is_dir(): continue",
        "        data = archive.read(entry)",
        "        if not data.startswith(b'%PDF-'): raise ValueError(entry.filename)",
        "        entries.append(dict(name=entry.filename, sha256=hashlib.sha256(data).hexdigest()))",
        "    print(json.dumps(entries))",
      ].join("\n"),
      path,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(output);
}

async function quantityBatch(page: Page, sheets: Sheet[], snap: Snapshot) {
  await openSavedQuantitySheets(page);
  const all = page.getByText("全选当前筛选结果统计表", { exact: true });
  // A preceding workflow test may leave additional sheets protected by a settlement.
  const response = await page.request.get("/api/quantity-sheets?limit=10&offset=0");
  await expect(response).toBeOK();
  const {
    page: { total },
  }: { page: { total: number } } = await response.json();
  expect(total).toBeGreaterThanOrEqual(26);
  const pages = Math.ceil(total / 10);
  await expect(records(page)).toHaveCount(10);
  await expect(button(page, `第 1 页，共 ${pages} 页`)).toBeVisible();
  await expect(button(page, "本页操作")).toHaveCount(0);
  await expect(button(page, "清空选择")).toHaveCount(0);
  await all.click();
  await expect(page.getByText(`已选 ${total} 项`, { exact: true })).toBeVisible();
  await button(page, "下一页").click();
  await expect(button(page, `第 2 页，共 ${pages} 页`)).toBeVisible();
  await expect(records(page).locator("input[type=checkbox]:checked")).toHaveCount(10);
  await button(page, "上一页").click();
  await expect(button(page, `第 1 页，共 ${pages} 页`)).toBeVisible();
  await filterSheets(page, sheets, snap, "quantity");
  await expect(page.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  const record = records(page).filter({ hasText: sheets[0].iacuc });
  await expect(record.locator("dt:visible")).toHaveText([
    "月份",
    "房间",
    "项目负责人",
    "实验负责人",
    "到期日",
    "登记人员",
    "更新时间",
    "状态",
  ]);
  await expect(record.getByText("结算锁定", { exact: true })).toBeVisible();
  for (const name of ["编辑", "删除"]) await expect(button(record, name)).toBeDisabled();
  await expect(button(record, "预览")).toBeEnabled();
  await record.locator(".mobile-select-record").click();
  await expect(page.getByText("已选 1 项", { exact: true })).toBeVisible();
  await all.click();
  await expect(page.getByText("已选 2 项", { exact: true })).toBeVisible();
  await snap("quantity-selection", "数量表全选筛选结果");
  await button(page, "本页操作").click();
  await expect(menuItem(page, "批量下载附件")).toBeEnabled();
  await snap("quantity-actions", "数量表批量下载操作");
  const archive = await exportFromMenu(page, "批量下载附件");
  expect(archive.payload.kind).toBe("quantity_paper_attachments");
  expect(archive.payload.ids.sort()).toEqual(sheets.map((sheet) => sheet.id).sort());
  expect(archive.name).toBe("数量统计表纸质附件 批量下载.zip");
  const files = archiveFiles(archive.path);
  expect(files.map((file) => file.name).sort()).toEqual(
    sheets.map((s) => s.pi + "/" + s.paperAttachment.fileName).sort(),
  );
  for (const sheet of sheets) {
    const paper = await page.request.get("/api/quantity-sheets/" + sheet.id + "/paper-attachment");
    await expect(paper).toBeOK();
    expect(files).toContainEqual({
      name: sheet.pi + "/" + sheet.paperAttachment.fileName,
      sha256: createHash("sha256")
        .update(await paper.body())
        .digest("hex"),
    });
  }
  return files;
}

async function settlementBatch(page: Page, sheets: Sheet[], papers: FileDigest[], snap: Snapshot) {
  await openNavigationEntry(page, "结算管理", "结算列表");
  await expect(page.getByText("全选当前筛选结果结算项", { exact: true })).toBeVisible();
  await filterSheets(page, sheets, snap, "settlement");
  const first = records(page).filter({ hasText: sheets[0].pi });
  await first.getByRole("button", { name: /详情/ }).click();
  await expect(first).toContainText(sheets[0].iacuc);
  await button(first, "预览结算单").click();
  const preview = page.getByRole("dialog").filter({ has: page.locator('iframe[title="结算单预览"]') });
  await expect(page.frameLocator('iframe[title="结算单预览"]').locator("body")).toContainText(sheets[0].pi);
  await snap("settlement-preview", "结算单预览");
  await button(preview, "下载结算资料").click();
  const summary = await exportFromMenu(page, "饲养费核算汇总表（PDF）");
  const items = sheets.map(({ pi, month }) => ({ pi, month, sourceType: "quantity_sheet" }));
  expect(summary.payload).toMatchObject({ kind: "billing_statement", items: [items[0]] });
  const pdf = await readFile(summary.path);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  await button(preview, "关闭").click();
  await expect(preview).toBeHidden();
  await page.getByText("全选当前筛选结果结算项", { exact: true }).click();
  await expect(page.getByText("已选 2 项", { exact: true })).toBeVisible();
  await expect(button(page, "批量发起结算")).toBeDisabled();
  await button(page, "本页操作").click();
  await expect(menuItem(page, "批量下载附件")).toBeEnabled();
  await snap("settlement-actions", "结算资料批量下载操作");
  const archive = await exportFromMenu(page, "批量下载附件");
  expect(archive.name).toBe("饲养费结算资料 批量下载.zip");
  expect(archive.payload).toEqual({ kind: "settlement_paper_attachments", items: expect.arrayContaining(items) });
  expect(archive.payload.items).toHaveLength(2);
  const files = archiveFiles(archive.path);
  const summaries = sheets.map(
    ({ pi, month }) => pi + "/" + pi + "课题组实验动物饲养费核算汇总表 " + month.replace("-", "年") + "月.pdf",
  );
  expect(files.map((file) => file.name).sort()).toEqual([...papers.map((file) => file.name), ...summaries].sort());
  for (const paper of papers) expect(files).toContainEqual(paper);
  expect(files).toContainEqual({
    name: sheets[0].pi + "/" + summary.name,
    sha256: createHash("sha256").update(pdf).digest("hex"),
  });
}

async function workflow(page: Page) {
  const response = await page.request.get("/api/billing-workflows?limit=10");
  await expect(response).toBeOK();
  const workflows: { pi: string; id: string }[] = (await response.json()).items;
  const target = workflows.find((item) => item.pi === "演示课题组1");
  if (!target) throw new Error("演示结算流程未生成");
  await openWorkflowCenter(page);
  const row = records(page).filter({ hasText: target.pi });
  await expect(row.getByText("已发起", { exact: true })).toBeVisible();
  return { row, id: target.id };
}

async function persisted(page: Page, id: string, status: string) {
  const response = await page.request.get("/api/billing-workflows/" + id);
  await expect(response).toBeOK();
  const detail = await response.json();
  expect(detail.workflow).toMatchObject({ id, workflowStatus: status });
  return detail.events;
}

// Opt in with UI_MOBILE_CAPTURE=1 and a fresh, single-worker managed E2E database.
if (process.env.UI_MOBILE_CAPTURE === "1") {
  test.describe.configure({ mode: "default" });
  test.beforeEach(async ({ page }) => {
    test.setTimeout(210_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  });
  test("mobile billing flow downloads", async ({ page }, info) => {
    await prepareCoverage(page, "admin");
    const sheets = await Promise.all([savedSheet(page, 0), savedSheet(page, 1)]);
    const { snap } = coverageProbe(page, info, "flow");
    await page.goto("/app");
    const papers = await quantityBatch(page, sheets, snap);
    await settlementBatch(page, sheets, papers, snap);
    await openSavedQuantitySheets(page);
    await expect(records(page)).toHaveCount(2);
    await expect(button(page, "筛选IACUC")).toContainText("2");
    await expect(page.getByText(/^已选 \d+ 项/)).toHaveCount(0);
  });
  test("mobile billing flow calculates a nonzero settlement from the saved sheet without issuing it", async ({
    page,
  }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = coverageProbe(page, info, "flow");
    const sheet = await savedSheet(page, 9);
    expect(sheet).toMatchObject({ initialCageCount: 11, rows: [expect.objectContaining({ cageCount: 11 })] });
    // For this fixture one of eleven cages is billable at 450 fen/day.
    const [year, month] = sheet.month.split("-").map(Number);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const expected = (days * 450) / 100;
    await page.goto("/app");
    await openNavigationEntry(page, "结算管理", "结算列表");
    await filterSheets(page, [sheet], snap, "nonzero");
    const row = records(page).filter({ hasText: sheet.pi });
    await expect(row.getByText("¥" + expected.toFixed(2), { exact: true })).toBeVisible();
    await expect(row.getByText("未发起", { exact: true })).toBeVisible();
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && new URL(r.url()).pathname === "/api/billing-statements/generate-by-pi",
      ),
      button(row, "预览结算单").click(),
    ]);
    expect(response.request().postDataJSON()).toMatchObject({
      pi: sheet.pi,
      month: sheet.month,
      sourceType: "quantity_sheet",
      persist: false,
      initiate: false,
    });
    expect(response.ok()).toBe(true);
    const { statement, lines }: BillingStatementResponse = await response.json();
    expect(statement).toMatchObject({
      pi: sheet.pi,
      month: sheet.month,
      iacucs: [sheet.iacuc],
      sourceIds: [sheet.id],
      totalCageDays: 11 * days,
      totalFreeCageDays: 10 * days,
      totalBillableCageDays: days,
      totalAmount: expected,
    });
    expect(lines).toHaveLength(days);
    for (const [i, line] of lines.entries()) {
      expect(line).toMatchObject({
        cageCount: 11,
        freeCages: 10,
        billableCages: 1,
        amount: 4.5,
        cumulative: (i + 1) * 4.5,
      });
    }
    const total = page.frameLocator('iframe[title="结算单预览"]').locator(".summary-total-money");
    await expect(total).toHaveText(expected.toFixed(2));
    await total.scrollIntoViewIfNeeded();
    await snap("nonzero-total", "正数核算额与结算单总计");
    await button(page.getByRole("dialog"), "关闭").click();
    await expect(row.getByText("未发起", { exact: true })).toBeVisible();
    const workflows = await page.request.get("/api/billing-workflows?month=" + sheet.month + "&limit=100");
    await expect(workflows).toBeOK();
    expect((await workflows.json()).items).not.toContainEqual(expect.objectContaining({ pi: sheet.pi }));
  });
  test("mobile billing flow issues only the reviewed version and withdraws it with a reason", async ({
    page,
  }, info) => {
    await prepareCoverage(page, "admin");
    const { snap } = coverageProbe(page, info, "flow");
    const sheet = await savedSheet(page, 19);
    await page.goto("/app");
    await openNavigationEntry(page, "结算管理", "结算列表");
    await filterSheets(page, [sheet], snap, "issue");
    const row = records(page).filter({ hasText: sheet.pi });
    await expect(row.getByText("未发起", { exact: true })).toBeVisible();
    const writes: unknown[] = [];
    const endpoint = "/api/billing-statements/generate-by-pi";
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === endpoint && request.method() === "POST" && request.postDataJSON().persist)
        writes.push(request.postDataJSON());
    });
    await button(row, "预览结算单").click();
    const preview = page.getByRole("dialog").filter({ has: page.locator('iframe[title="结算单预览"]') });
    const [noticeResponse] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === endpoint && r.request().postDataJSON()?.view === "notice",
      ),
      button(preview, "发起结算流程").click(),
    ]);
    expect(noticeResponse.ok()).toBe(true);
    const { sourceVersions } = await noticeResponse.json();
    expect(sourceVersions).toBeTruthy();
    const notice = page.getByRole("dialog").filter({ has: page.getByLabel("邮件正文") });
    const confirm = button(notice, "确认并复制");
    await expect(confirm).toBeInViewport();
    await expect(notice.locator(".cl-mobile-panel-footer")).toContainText("确认并复制");
    await expect.poll(() => confirm.evaluate((node) => node.clientWidth)).toBeGreaterThan(200);
    const subject = await notice.locator(".settlement-notice-subject").innerText();
    const body = await notice.getByLabel("邮件正文").innerText();
    expect(body).toContain("应交总额为");
    await snap("issue-notice", "结算通知待确认");
    expect(writes).toHaveLength(0);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await confirm.click();
    await expect(preview.getByText("已发起结算流程", { exact: true })).toBeVisible();
    expect(writes).toEqual([
      expect.objectContaining({ pi: sheet.pi, month: sheet.month, initiate: true, sourceVersions }),
    ]);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(subject + "\n\n" + body);
    await button(preview, "关闭").click();
    await expect(row.getByText("已发起", { exact: true })).toBeVisible();
    // Tracking excludes generated drafts, so retain the issued ID for the audit check.
    const tracking = "/api/billing-workflows?month=" + sheet.month + "&limit=100";
    const result = await page.request.get(tracking);
    await expect(result).toBeOK();
    const workflows: { pi: string; id: string }[] = (await result.json()).items;
    const changed = workflows.filter((workflow) => workflow.pi === sheet.pi);
    expect(changed).toHaveLength(1);
    const id = changed[0].id;
    await persisted(page, id, "statement_sent");
    await page.getByText("全选当前筛选结果结算项", { exact: true }).click();
    await button(page.getByLabel("结算批量操作", { exact: true }), "撤回").click();
    const dialog = page.getByRole("dialog", { name: "批量撤回结算流程" });
    const withdraw = button(dialog, "撤回 1 个流程");
    await expect(withdraw).toBeDisabled();
    await dialog.getByLabel("撤回原因").fill("隔离核算复查");
    await expect(withdraw).toBeEnabled();
    await snap("issue-withdraw", "撤回原因与确认");
    await withdraw.click();
    await expect(dialog).toBeHidden();
    await expect(row.getByText("已生成", { exact: true })).toBeVisible();
    const remaining = await page.request.get(tracking);
    await expect(remaining).toBeOK();
    expect((await remaining.json()).items).not.toContainEqual(expect.objectContaining({ id }));
    const events = await persisted(page, id, "statement_generated");
    expect(events[0]).toMatchObject({ note: "隔离核算复查" });
    await snap("issue-withdrawn", "撤回后恢复已生成");
  });

  test("mobile billing flow authorized lock", async ({ page }, info) => {
    await prepareCoverage(page, "lock");
    const { snap } = coverageProbe(page, info, "flow");
    await page.goto("/app");
    const { row, id } = await workflow(page);
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === advance) writes.push(r.postDataJSON().toStatus);
    });
    const confirm = (name: string) => page.getByRole("dialog", { name: name + "该结算流程？", exact: true });
    await button(row, "锁定").click();
    await expect(confirm("锁定")).toBeVisible();
    await snap("lock-confirm", "归档确认");
    await button(confirm("锁定"), "取消").click();
    await expect(confirm("锁定")).toBeHidden();
    await persisted(page, id, "statement_sent");
    expect(writes).toEqual([]);
    async function change(action: string, status: string) {
      await button(row, action).click();
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === advance),
        button(confirm(action), action).click(),
      ]);
      expect(response.ok(), await response.text()).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({ workflowId: id, toStatus: status });
      await expect(confirm(action)).toBeHidden();
      return persisted(page, id, status);
    }
    await change("锁定", "statement_locked");
    await expect(row.getByText("已归档", { exact: true })).toBeVisible();
    await expect(row.locator("input[type=checkbox]")).toBeDisabled();
    for (const action of ["登记", "撤回", "锁定"]) await expect(button(row, action)).toHaveCount(0);
    await expect(button(row, "解锁")).toBeEnabled();
    await snap("locked", "归档后的只读保护");
    const events = await change("解锁", "statement_sent");
    expect(writes).toEqual(["statement_locked", "statement_sent"]);
    for (const eventType of ["statement_locked", "statement_unlocked"])
      expect(events).toContainEqual(expect.objectContaining({ eventType }));
    await expect(row.getByText("未归档", { exact: true })).toBeVisible();
    await expect(button(row, "登记")).toBeEnabled();
    await snap("unlocked", "解锁后恢复");
  });
  test("mobile billing flow staff protection", async ({ page }, info) => {
    await prepareCoverage(page, "staff");
    const { snap } = coverageProbe(page, info, "flow");
    await page.goto("/app");
    const { row, id } = await workflow(page);
    await expect(button(row, "登记")).toBeEnabled();
    for (const action of ["锁定", "解锁", "撤回"]) await expect(button(row, action)).toHaveCount(0);
    await expect(row.locator("input[type=checkbox]")).toHaveCount(0);
    const before = await persisted(page, id, "statement_sent");
    const response = await page.request.post(advance, {
      data: { workflowId: id, toStatus: "statement_locked", note: "演示权限核验" },
    });
    expect(response.status()).toBe(403);
    expect(await persisted(page, id, "statement_sent")).toEqual(before);
    await snap("staff", "无锁定授权的房间管理员");
  });
}
