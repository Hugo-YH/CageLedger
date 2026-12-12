import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page, Request, TestInfo } from "@playwright/test";
import type { BillingStatementResponse } from "../../src/contracts/billing";
import { expect, openNavigationEntry, openSavedQuantitySheets, openWorkflowCenter, test } from "./fixtures";
import { prepareCoverage } from "./mobileCoverageData";

type Sheet = { id: string; pi: string; month: string; iacuc: string; paperAttachment: { fileName: string } };
const generate = "/api/billing-statements/generate-by-pi";
const advance = "/api/billing-workflows/advance";
const posted = (r: Request, path: string) => r.method() === "POST" && new URL(r.url()).pathname === path;
const button = (target: Page | Locator, name: string) => target.getByRole("button", { name, exact: true });
const rowFor = (page: Page, sheet: Sheet) => page.getByRole("row").filter({ hasText: sheet.iacuc });
const preview = (page: Page) => page.getByRole("dialog").filter({ has: page.locator('iframe[title="结算单预览"]') });
const snap = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ path: info.outputPath("business-" + name + "-1440x900.png"), animations: "disabled" });

async function sheetAt(page: Page, index: number): Promise<Sheet> {
  const id = "ms-sheet-" + index;
  const res = await page.request.get("/api/quantity-sheets/" + id);
  await expect(res).toBeOK();
  const { item } = await res.json();
  expect(item).toMatchObject({ id, iacuc: "Z" + (2099100 + index), paperAttachment: { sheetId: id } });
  return item;
}

async function filterSheets(page: Page, sheets: Sheet[]) {
  await button(page, "筛选IACUC").click();
  const options = page.getByRole("group", { name: "筛选IACUC选项", exact: true });
  await options.getByRole("checkbox", { name: "多选", exact: true }).setChecked(sheets.length > 1);
  await options.locator("input.ant-input").fill(sheets[0].iacuc.slice(0, -1));
  for (const sheet of sheets) await options.getByRole("checkbox", { name: new RegExp(sheet.iacuc) }).check();
  await button(options, "完成").click();
  await expect(options).toBeHidden();
  await expect(page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: /^选择 / }) })).toHaveCount(
    sheets.length,
  );
  for (const sheet of sheets) await expect(rowFor(page, sheet)).toBeVisible();
}

async function workflowId(page: Page, sheet: Sheet) {
  const res = await page.request.get("/api/billing-workflows?month=" + sheet.month + "&limit=100");
  await expect(res).toBeOK();
  const items: { pi: string; id: string }[] = (await res.json()).items;
  const matches = items.filter((w) => w.pi === sheet.pi);
  expect(matches).toHaveLength(1);
  return matches[0].id;
}

async function audit(page: Page, id: string, status: string) {
  const res = await page.request.get("/api/billing-workflows/" + id);
  await expect(res).toBeOK();
  const { workflow, events } = await res.json();
  expect(workflow).toMatchObject({ id, workflowStatus: status });
  return events as { note: string; eventType: string }[];
}

function pdfDigest(name: string, data: Buffer) {
  expect(data.subarray(0, 5).toString()).toBe("%PDF-");
  return [name, createHash("sha256").update(data).digest("hex")];
}

async function downloadBatch(page: Page, actions: Locator, files: string[][]) {
  const [request, archive] = await Promise.all([
    page.waitForRequest((r) => posted(r, "/api/pdf-exports")),
    page.waitForEvent("download", { timeout: 60_000 }),
    button(actions, "批量下载附件").click(),
  ]);
  // Compare every path and digest, including duplicate ZIP entries, without extracting to disk.
  const script = [
    "import hashlib, json, sys, zipfile",
    "with zipfile.ZipFile(sys.argv[1]) as z:",
    "    print(json.dumps([[e.filename, hashlib.sha256(z.read(e)).hexdigest()] for e in z.infolist() if not e.is_dir()]))",
  ].join("\n");
  const entries = execFileSync(process.execPath, ["scripts/run_python.mjs", "-c", script, await archive.path()], {
    encoding: "utf8",
  });
  expect(JSON.parse(entries).sort()).toEqual([...files].sort());
  return request.postDataJSON();
}

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  });

  test("desktop business reconciles the nonzero preview, confirms one version and withdraws with an audit note", async ({
    page,
    browserName,
  }, info) => {
    await prepareCoverage(page, "admin");
    const sheet = await sheetAt(page, 9);
    const [year, month] = sheet.month.split("-").map(Number);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    // The fixture has eleven cages, ten free. Each billable cage day costs 450 fen.
    const amount = (days * 450) / 100;
    const writes: unknown[] = [];
    page.on("request", (r) => {
      if (posted(r, generate) && r.postDataJSON().persist) writes.push(r.postDataJSON());
    });
    await page.goto("/app");
    await openNavigationEntry(page, "结算管理", "结算列表");
    await filterSheets(page, [sheet]);
    const row = rowFor(page, sheet);
    await expect(row.getByText("未发起", { exact: true })).toBeVisible();
    await expect(row.getByText("¥" + amount.toFixed(2), { exact: true })).toBeVisible();
    const [res] = await Promise.all([
      page.waitForResponse((r) => posted(r.request(), generate)),
      button(row, "预览结算单").click(),
    ]);
    expect(res.ok()).toBe(true);
    expect(res.request().postDataJSON()).toMatchObject({
      sourceType: "quantity_sheet",
      persist: false,
      initiate: false,
    });
    const { statement, lines }: BillingStatementResponse = await res.json();
    expect(statement).toMatchObject({
      pi: sheet.pi,
      month: sheet.month,
      sourceIds: [sheet.id],
      iacucs: [sheet.iacuc],
      totalCageDays: 11 * days,
      totalFreeCageDays: 10 * days,
      totalBillableCageDays: days,
      totalAmount: amount,
    });
    expect(lines).toHaveLength(days);
    expect(lines.at(-1)).toMatchObject({ amount: 4.5, cumulative: amount });
    const total = page.frameLocator('iframe[title="结算单预览"]').locator(".summary-total-money");
    await expect(total).toHaveText(amount.toFixed(2));
    await total.scrollIntoViewIfNeeded();
    await snap(page, info, "amount");
    const [notice] = await Promise.all([
      page.waitForResponse((r) => posted(r.request(), generate) && r.request().postDataJSON().view === "notice"),
      button(preview(page), "发起结算流程").click(),
    ]);
    expect(notice.ok()).toBe(true);
    const { sourceVersions } = await notice.json();
    expect(sourceVersions).toBeTruthy();
    const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("邮件正文") });
    await expect(dialog.getByLabel("邮件正文")).toContainText("应交总额为");
    await expect(button(dialog, "确认并复制")).toBeInViewport();
    await snap(page, info, "notice");
    expect(writes).toHaveLength(0);
    if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await button(dialog, "确认并复制").click();
    await expect(preview(page).getByText("已发起结算流程", { exact: true })).toBeVisible();
    expect(writes).toEqual([
      expect.objectContaining({ pi: sheet.pi, month: sheet.month, initiate: true, sourceVersions }),
    ]);
    await page.keyboard.press("Escape");
    await expect(preview(page)).toBeHidden();
    await expect(row.getByText("已发起", { exact: true })).toBeVisible();
    const id = await workflowId(page, sheet);
    await audit(page, id, "statement_sent");
    await row.getByRole("checkbox").check();
    await snap(page, info, "issued");
    await button(page.getByRole("group", { name: "结算批量操作", exact: true }), "撤回").click();
    const withdraw = page.getByRole("dialog", { name: "批量撤回结算流程", exact: true });
    const submit = button(withdraw, "撤回 1 个流程");
    await expect(submit).toBeDisabled();
    const reason = "隔离环境复核计费笼日";
    await withdraw.getByLabel("撤回原因").fill(reason);
    await expect(submit).toBeEnabled();
    await snap(page, info, "withdraw");
    await submit.click();
    await expect(withdraw).toBeHidden();
    await expect(row.getByText("已生成", { exact: true })).toBeVisible();
    const events = await audit(page, id, "statement_generated");
    expect(events[0]).toMatchObject({ note: reason });
    await snap(page, info, "withdrawn");
  });

  test("desktop business verifies both filtered ZIPs against authorized originals and rejects anonymous requests", async ({
    page,
    request,
  }, info) => {
    await prepareCoverage(page, "admin");
    const sheets = await Promise.all([sheetAt(page, 0), sheetAt(page, 1)]);
    await page.goto("/app");
    await openSavedQuantitySheets(page);
    await filterSheets(page, sheets);
    const files: string[][] = [];
    for (const sheet of sheets) {
      const row = rowFor(page, sheet);
      await expect(row.getByText("结算锁定", { exact: true })).toBeVisible();
      for (const action of ["编辑", "删除"]) await expect(button(row, action)).toBeDisabled();
      const path = "/api/quantity-sheets/" + sheet.id + "/paper-attachment";
      expect((await request.get(path)).status()).toBe(401);
      const original = await page.request.get(path);
      await expect(original).toBeOK();
      files.push(pdfDigest(sheet.pi + "/" + sheet.paperAttachment.fileName, await original.body()));
    }
    const saved = page.getByRole("group", { name: "已保存统计表操作", exact: true });
    await page.getByRole("checkbox", { name: "全选当前筛选结果统计表", exact: true }).click();
    await expect(saved).toContainText("已选 2 项");
    await snap(page, info, "paper-selection");
    const papers = await downloadBatch(page, saved, files);
    expect(papers).toEqual({
      kind: "quantity_paper_attachments",
      ids: expect.arrayContaining(sheets.map((s) => s.id)),
    });
    expect(papers.ids).toHaveLength(sheets.length);
    await openNavigationEntry(page, "结算管理", "结算列表");
    await filterSheets(page, sheets);
    for (const sheet of sheets) {
      await button(rowFor(page, sheet), "预览结算单").click();
      await expect(page.frameLocator('iframe[title="结算单预览"]').locator("body")).toContainText(sheet.pi);
      await button(preview(page), "下载结算资料").click();
      const [summary] = await Promise.all([
        page.waitForEvent("download", { timeout: 60_000 }),
        page.getByRole("menuitem", { name: "饲养费核算汇总表（PDF）", exact: true }).click(),
      ]);
      files.push(pdfDigest(sheet.pi + "/" + summary.suggestedFilename(), await readFile(await summary.path())));
      await page.keyboard.press("Escape");
      await expect(preview(page)).toBeHidden();
    }
    const actions = page.getByRole("group", { name: "结算批量操作", exact: true });
    await page.getByRole("checkbox", { name: "全选当前筛选结果结算项", exact: true }).click();
    await expect(button(actions, "批量发起结算")).toBeDisabled();
    await expect(button(actions, "批量下载附件")).toBeEnabled();
    await snap(page, info, "settlement-selection");
    const bundle = await downloadBatch(page, actions, files);
    const items = sheets.map(({ pi, month }) => ({ pi, month, sourceType: "quantity_sheet" }));
    expect(bundle).toEqual({ kind: "settlement_paper_attachments", items: expect.arrayContaining(items) });
    expect(bundle.items).toHaveLength(sheets.length);
    for (const data of [papers, bundle]) expect((await request.post("/api/pdf-exports", { data })).status()).toBe(401);
  });

  for (const role of ["staff", "lock"] as const) {
    test("desktop business protects archive actions for " + role, async ({ page }, info) => {
      await prepareCoverage(page, role);
      const sheet = await sheetAt(page, 0);
      const id = await workflowId(page, sheet);
      const before = await audit(page, id, "statement_sent");
      await page.goto("/app");
      await openWorkflowCenter(page);
      const row = rowFor(page, sheet);
      await expect(button(row, "登记")).toBeEnabled();
      if (role === "staff") {
        await expect(row.getByRole("checkbox")).toHaveCount(0);
        for (const action of ["锁定", "解锁", "撤回"]) await expect(button(row, action)).toHaveCount(0);
        const denied = await page.request.post(advance, {
          data: { workflowId: id, toStatus: "statement_locked", note: "演示权限核验" },
        });
        expect(denied.status()).toBe(403);
        expect(await audit(page, id, "statement_sent")).toEqual(before);
        await snap(page, info, "staff");
        return;
      }
      const writes: string[] = [];
      page.on("request", (r) => {
        if (posted(r, advance)) writes.push(r.postDataJSON().toStatus);
      });
      await row.getByRole("checkbox").check();
      const popup = (action: string) => page.getByRole("tooltip").filter({ hasText: action + "该结算流程？" });
      await button(row, "锁定").click();
      await expect(popup("锁定")).toBeVisible();
      await snap(page, info, "lock-confirm");
      await button(popup("锁定"), "取消").click();
      await expect(popup("锁定")).toBeHidden();
      expect(await audit(page, id, "statement_sent")).toEqual(before);
      expect(writes).toEqual([]);
      async function change(action: string, status: string) {
        await button(row, action).click();
        const [res] = await Promise.all([
          page.waitForResponse((r) => posted(r.request(), advance)),
          button(popup(action), action).click(),
        ]);
        expect(res.ok()).toBe(true);
        expect(res.request().postDataJSON()).toMatchObject({ workflowId: id, toStatus: status });
        await expect(popup(action)).toBeHidden();
        return audit(page, id, status);
      }
      await change("锁定", "statement_locked");
      await expect(row.getByText("已归档", { exact: true })).toBeVisible();
      await expect(row.getByRole("checkbox")).toBeDisabled();
      await expect(row.getByRole("checkbox")).not.toBeChecked();
      for (const action of ["锁定", "登记", "撤回"]) await expect(button(row, action)).toHaveCount(0);
      await expect(button(row, "解锁")).toBeEnabled();
      await snap(page, info, "locked");
      const events = await change("解锁", "statement_sent");
      expect(writes).toEqual(["statement_locked", "statement_sent"]);
      for (const eventType of ["statement_locked", "statement_unlocked"])
        expect(events).toContainEqual(expect.objectContaining({ eventType }));
      await expect(row.getByText("未归档", { exact: true })).toBeVisible();
      await expect(button(row, "登记")).toBeEnabled();
      await snap(page, info, "unlocked");
    });
  }
}
