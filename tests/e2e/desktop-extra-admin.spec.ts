import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import { expect, openNavigationEntry, openSettingsView, selectAntOptionByKeyboard, test } from "./fixtures";

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath("flow-admin-" + name + ".png"), animations: "disabled" });
}

async function read(page: Page, path: string) {
  const response = await page.request.get(path, { maxRedirects: 0 });
  await expect(response).toBeOK();
  return response.json();
}

async function checkAudit(page: Page, logs: { id: string; action: string }[], action: string, entityId: string) {
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ action, id: expect.any(String) });
  const audit = await read(page, "/api/audit-events?limit=100&offset=0");
  expect(audit.items).toContainEqual(
    expect.objectContaining({ id: logs[0].id, action, entityId, actorUsername: "admin" }),
  );
}

function monthlyBook(month: string, pi: string) {
  return execFileSync(
    process.execPath,
    [
      "scripts/run_python.mjs",
      "-c",
      [
        "import io, json, sys",
        "from openpyxl import Workbook",
        "month, pi = json.load(sys.stdin)",
        "w = Workbook()",
        "s = w.active",
        "s.title = month",
        "s.append(['项目负责人','IACUC','产生的饲养费','单位支持','应缴纳'])",
        "s.append([pi, 'Z2019071', 123.45, 12.34, 111.11])",
        "s.append([pi, 'Z2019072', 100.01, 0, 100.01])",
        "with io.BytesIO() as buf:",
        "    w.save(buf)",
        "    w.close()",
        "    sys.stdout.buffer.write(buf.getvalue())",
      ].join("\n"),
    ],
    { input: JSON.stringify([month, pi]) },
  );
}

if (process.env.UI_DESKTOP_CAPTURE === "1") {
  test.beforeEach(async ({ page, baseURL }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(15_000);
    expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const { database } = await read(page, "/api/health");
    expect(database).toMatch(/(?:^|\/)cageledger-e2e-[^/]+\/cageledger\.sqlite$/);
    const login = await page.request.post("/api/auth/login", {
      data: { username: "admin", password: "admin123" },
      maxRedirects: 0,
    });
    await expect(login).toBeOK();
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("desktop admin imports one historical monthly ledger and reconciles both project amounts", async ({
    page,
  }, info) => {
    const month = "2019-07";
    const pi = "台账验收" + randomUUID().slice(0, 8);
    const path = "/api/reimbursement-records/import-monthly";
    const file = {
      name: "monthly-201907.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: monthlyBook(month, pi),
    };
    await page.goto("/app");
    await openSettingsView(page, "历史台账导入");
    const input = page
      .locator(".data-import-dragger")
      .filter({ hasText: "导入月汇总 Excel" })
      .locator('input[type="file"]');
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === path),
      input.setInputFiles(file),
    ]);
    expect(response.status()).toBe(201);
    const result = await response.json();
    expect(result).toMatchObject({ filename: file.name, months: [month], count: 1 });
    expect(result.items).toHaveLength(1);
    await expect(page.getByText("文件导入已完成", { exact: true }).first()).toBeVisible();
    await capture(page, info, "ledger-imported");
    const expected = {
      pi,
      month,
      source: "imported",
      currentMonthAmount: 223.46,
      supportAmount: 12.34,
      payableAmount: 211.12,
      iacucs: ["Z2019071", "Z2019072"],
    };
    expect(result.items[0]).toMatchObject(expected);
    const saved = await read(page, "/api/reimbursement-records/" + encodeURIComponent(result.items[0].id));
    expect(saved.item).toMatchObject({ ...expected, unpaidAmount: 211.12 });
    expect(saved.item.details).toMatchObject([
      { iacuc: "Z2019071", payableAmount: 111.11 },
      { iacuc: "Z2019072", payableAmount: 100.01 },
    ]);
    expect(saved.history).toHaveLength(1);
    expect(saved.workflow).toBeNull();
    await checkAudit(page, result.auditLogs, "reimbursement.import_monthly", "monthly:1");
  });

  test("desktop admin changes one principal identity with a version and reloads its allowance", async ({
    page,
  }, info) => {
    const pi = "身份验收" + randomUUID().slice(0, 8);
    const list = "/api/principal-identities";
    const path = list + "/" + encodeURIComponent(pi);
    // Seed an isolated personal record. Never replace the shared project index.
    const initial = await page.request.put(path, { data: { principalType: "independent" } });
    await expect(initial).toBeOK();
    const { item } = await initial.json();
    expect(item).toMatchObject({ pi, principalType: "independent", freeCageAllowance: 10 });
    await page.goto("/app");
    await openSettingsView(page, "项目负责人管理");
    const search = page.getByRole("searchbox", { name: "检索项目负责人", exact: true });
    await search.fill(pi);
    const row = page.getByRole("row").filter({ hasText: pi });
    await expect(row).toHaveCount(1);
    await expect(row.getByRole("cell", { name: "10", exact: true })).toBeVisible();
    await selectAntOptionByKeyboard(page, row.getByRole("combobox"));
    await expect(row.getByText("PI", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(row.getByText("保存后每天免费 20 笼", { exact: true })).toBeVisible();
    await capture(page, info, "principal-preview");
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === path),
      row.getByRole("button", { name: "保存 " + pi + " 的负责人身份" }).click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      pi,
      principalType: "pi",
      expectedUpdatedAt: item.updatedAt,
    });
    const changed = await response.json();
    expect(changed.item).toMatchObject({ pi, principalType: "pi", freeCageAllowance: 20 });
    const allowance = row.getByRole("cell", { name: "20", exact: true });
    await expect(allowance).toBeVisible();
    const refreshed = await read(page, list);
    expect(refreshed.items.filter((entry: { pi: string }) => entry.pi === pi)).toEqual([changed.item]);
    await checkAudit(page, changed.auditLogs, "principal_identity.updated", pi);
    await expect(row.getByRole("button", { name: "保存 " + pi + " 的负责人身份" })).toBeDisabled();
    // A stale tab still sees an unconfigured principal. Never overwrite the saved allowance.
    const conflict = await page.request.put(path, { data: { principalType: "independent", expectedUpdatedAt: "" } });
    expect(conflict.status()).toBe(409);
    const afterConflict = await read(page, list);
    expect(afterConflict.items.find((entry: { pi: string }) => entry.pi === pi)).toEqual(changed.item);
    const audit = await read(page, "/api/audit-events?limit=100&offset=0");
    expect(audit.items.filter((event: { entityId: string }) => event.entityId === pi)).toHaveLength(2);
    await page.reload();
    await search.fill(pi);
    await expect(allowance).toBeVisible();
    await capture(page, info, "principal-saved");
  });

  test("desktop admin records and closes one inspection finding and reads back the event history", async ({
    page,
  }, info) => {
    const suffix = randomUUID().slice(0, 8);
    const roomId = "desktop-check-" + suffix;
    const roomName = "巡检验收" + suffix;
    const room = await page.request.post("/api/rooms", {
      data: { item: { id: roomId, name: roomName, defaultSpecies: "mouse", facility: "zhujiang" } },
    });
    await expect(room).toBeOK();
    const moduleCode = "abnormalAnimalAssessment";
    const nodeCode = "abnormal_07_02_01";
    const created = await page.request.post("/api/animal-inspections", {
      data: {
        roomId,
        moduleCodes: [moduleCode],
        answers: [{ moduleCode, nodeCode, outcome: "abnormal", animalIdentifier: "TEST-" + suffix }],
      },
    });
    await expect(created).toBeOK();
    const { item } = await created.json();
    const path = "/api/animal-inspections/" + encodeURIComponent(item.id);
    const submitted = await page.request.post(path + "/submit", { data: { expectedUpdatedAt: item.updatedAt } });
    await expect(submitted).toBeOK();
    const { findings } = await submitted.json();
    expect(findings).toHaveLength(1);
    const id = findings[0].id;
    const findingPath = "/api/animal-inspection-findings/" + encodeURIComponent(id);
    await page.goto("/app");
    await openNavigationEntry(page, "动物管理", "异常处置");
    const row = page.getByRole("row").filter({ hasText: roomName });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "处置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "异常处置", exact: true });
    const close = dialog.getByRole("button", { name: "确认关闭", exact: true });
    await expect(close).toBeDisabled();
    const responsibleName = "巡检验收员";
    const actionNote = "隔离环境核对记录";
    const conclusion = "复查已完成 " + suffix;
    await dialog.getByLabel("实际措施", { exact: true }).fill(actionNote);
    await dialog.getByLabel("责任人", { exact: true }).fill(responsibleName);
    const [saved] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname === findingPath + "/actions",
      ),
      dialog.getByRole("button", { name: "保存处置", exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    const update = await saved.json();
    expect(update.item).toMatchObject({ id, actionNote, responsibleName });
    await checkAudit(page, update.auditLogs, "animal_inspection.finding_updated", id);
    await dialog.getByLabel("关闭结论", { exact: true }).fill(conclusion);
    await expect(close).toBeEnabled();
    await capture(page, info, "finding-action");
    const [resolved] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname === findingPath + "/resolve",
      ),
      close.click(),
    ]);
    expect(resolved.ok()).toBe(true);
    await expect(dialog).toBeHidden();
    await expect(row).toContainText("已关闭");
    await checkAudit(page, (await resolved.json()).auditLogs, "animal_inspection.finding_resolved", id);
    const detail = await read(page, path);
    expect(detail.findings).toHaveLength(1);
    const result = detail.findings[0];
    expect(result).toMatchObject({
      id,
      roomId,
      nodeCode,
      status: "resolved",
      responsibleName,
      actionNote: conclusion,
      resolvedAt: expect.stringMatching(/\d{4}-\d\d-\d\d/),
    });
    expect(result.events).toHaveLength(3);
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ payload: expect.objectContaining({ eventType: "created", findingId: id }) }),
        expect.objectContaining({
          payload: expect.objectContaining({ eventType: "action_updated", note: actionNote }),
        }),
        expect.objectContaining({ payload: expect.objectContaining({ eventType: "resolved", note: conclusion }) }),
      ]),
    );
    await page.reload();
    await expect(row).toContainText("已关闭");
    await capture(page, info, "finding-resolved");
  });
}
