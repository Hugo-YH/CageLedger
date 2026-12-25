import { compatibilityCase } from "./compatibilityCases";
import { authenticateAuditAdmin, openAuditWorkspace } from "./auditSession";
import { randomUUID } from "node:crypto";
import { ensureTestInfrastructure, expect, mockReleaseAnnouncements, openNavigationEntry, test } from "./fixtures";
import type { Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByLabel("用户名", { exact: true })).toBeHidden();
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 844, height: 390 },
  { width: 390, height: 844 },
]) {
  test.describe(`quarantine ${size.width}`, () => {
    test.use({ hasTouch: size.width === 390 });
    test("create manual sentinel batch with accessible reduced-motion overlays", async ({ page }, testInfo) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() =>
        Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true }),
      );
      await login(page);
      await openNavigationEntry(page, "检疫管理", "检疫批次");
      await expect(page.getByRole(size.width < 768 ? "button" : "combobox", { name: "检疫池范围" })).toBeVisible();
      const poolStyle = await page.locator('section[data-feature="quarantine"]').evaluate((el) => ({
        display: getComputedStyle(el).display,
        gap: getComputedStyle(el).gap,
        overflow: document.documentElement.scrollWidth > innerWidth,
      }));
      expect(poolStyle.overflow).toBe(false);
      await testInfo.attach("pool-computed-style", {
        body: JSON.stringify(poolStyle),
        contentType: "application/json",
      });
      await page.screenshot({ path: testInfo.outputPath("pool.png"), fullPage: true });
      await page.getByRole("button", { name: "新建检疫批次", exact: true }).click();
      const batchNumberInput = page.getByRole("textbox", { name: "检疫批次编号", exact: true });
      await expect(batchNumberInput).toHaveValue(/^B\d{8}$/);
      const batchName = await batchNumberInput.inputValue();
      await page.getByText("手工补充来源（哨兵鼠等）", { exact: true }).click();
      await page.getByRole("combobox", { name: "手工供应商", exact: true }).fill("测试供应商");
      await page.getByRole("button", { name: "添加手工来源" }).click();
      await expect(page.getByText("已添加手工来源", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "保存检疫批次" }).click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await openNavigationEntry(page, "检疫管理", "寄生虫检测");
      await page.getByRole("button", { name: "新建检测记录", exact: true }).click();
      await page.getByRole("searchbox", { name: "搜索待填写检疫批次" }).fill(batchName);
      await page.getByRole("searchbox", { name: "搜索待填写检疫批次" }).press("Enter");
      await page
        .getByRole(size.width < 768 ? "article" : "row")
        .filter({ hasText: batchName })
        .getByRole("button", { name: "选择并填写" })
        .click();
      await page.getByRole("button", { name: /添加样本/ }).click();
      await page.getByRole("combobox", { name: "混样来源 1", exact: true }).click();
      await expect(page.locator(".ant-select-dropdown").filter({ visible: true })).toBeInViewport();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await expect(page.locator(".ant-select-dropdown").filter({ visible: true })).toHaveCount(0);
      const root = page.locator('section[data-feature="quarantine"]');
      const style = await root.evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          display: computed.display,
          minWidth: computed.minWidth,
          gap: computed.gap,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          popups: [...document.querySelectorAll(".ant-select-dropdown")].map((node) => ({
            rect: node.getBoundingClientRect().toJSON(),
            display: getComputedStyle(node).display,
            visibility: getComputedStyle(node).visibility,
            className: node.className,
          })),
          wide: [...document.querySelectorAll("body *")]
            .filter((node) => {
              const rect = node.getBoundingClientRect();
              return rect.right > window.innerWidth + 1 || rect.left < -1;
            })
            .filter((node) => !node.closest(".ant-table-content"))
            .slice(0, 15)
            .map((node) => ({
              tag: node.tagName,
              className: node.className,
              left: Math.round(node.getBoundingClientRect().left),
              right: Math.round(node.getBoundingClientRect().right),
            })),
        };
      });
      await testInfo.attach("computed-style", { body: JSON.stringify(style), contentType: "application/json" });
      expect(style.overflow).toBe(false);
      const recordStyle = await page.locator(".quarantine-record-workspace").evaluate((element) => ({
        display: getComputedStyle(element).display,
        columns: getComputedStyle(element).gridTemplateColumns,
        contentDisplay: getComputedStyle(element.querySelector(".quarantine-record-content")!).display,
        anchorDisplay: getComputedStyle(element.querySelector(".quarantine-record-anchor")!).display,
        toolbarPosition: getComputedStyle(
          document.querySelector('[data-ui="workspace-toolbar"][aria-label="检测记录编辑操作"]')!,
        ).position,
        samplingDateWidth: Math.round(
          document
            .querySelector<HTMLElement>('[aria-label="采样日期"]')!
            .closest<HTMLElement>('.ant-picker, [data-ui="mobile-input-action"]')!
            .getBoundingClientRect().width,
        ),
      }));
      expect(recordStyle.contentDisplay).toBe("flex");
      expect(recordStyle.anchorDisplay).toBe(size.width <= 1024 ? "none" : "block");
      expect(recordStyle.toolbarPosition).toBe(size.height <= 500 ? "relative" : "sticky");
      expect(recordStyle.samplingDateWidth).toBeGreaterThanOrEqual(140);
      await testInfo.attach("record-computed-style", {
        body: JSON.stringify(recordStyle),
        contentType: "application/json",
      });
      const editorToolbar = page.getByRole("group", { name: "检测记录编辑操作", exact: true });
      await expect(
        editorToolbar.locator(size.width < 768 ? ".adm-button-primary:not(.adm-button-fill-none)" : ".ant-btn-primary"),
      ).toHaveCount(1);
      await expect(root.locator('[data-ui="workspace-toolbar"]')).toHaveCount(1);
      if (size.height > 500) {
        await page
          .locator(".quarantine-record-content .quarantine-record-section")
          .last()
          .evaluate((element) => element.scrollIntoView({ block: "start" }));
        await expect(editorToolbar.getByRole("button", { name: "保存检测草稿" })).toBeInViewport();
        await editorToolbar.getByRole("button", { name: "保存检测草稿" }).focus();
        await expect(editorToolbar.getByRole("button", { name: "保存检测草稿" })).toBeFocused();
      }
      await page.screenshot({ path: testInfo.outputPath("quarantine.png"), fullPage: true });
      await page.getByRole("button", { name: "保存检测草稿" }).click();
      await expect(page.getByText("当前内容已保存", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "上传原始资料" })).toBeEnabled();
      await page
        .locator('input[type="file"]')
        .setInputFiles({ name: "原始记录.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n") });
      await expect(
        page.getByLabel("寄生虫检测", { exact: true }).getByText("原始记录.pdf", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "下载 原始记录.pdf", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "返回批次", exact: true }).click();
      await expect(page.getByRole("button", { name: "编辑检测", exact: true })).toBeVisible();
      if (size.width < 768) {
        await page.getByRole("tab", { name: "原始资料", exact: true }).click();
        await expect(page.getByRole("tab", { name: "原始资料", exact: true })).toHaveAttribute("aria-selected", "true");
      } else {
        await page.getByRole("tab", { name: "原始资料", exact: true }).focus();
        await page.keyboard.press("Enter");
      }
      await expect(
        page.getByLabel("寄生虫检测", { exact: true }).getByText("原始记录.pdf", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "下载 原始记录.pdf", exact: true })).toBeVisible();
    });
  });
}

test("quarantine APIs authenticate, audit and preserve report versions", async ({ page, playwright, baseURL }) => {
  const anon = await playwright.request.newContext({ baseURL });
  expect((await anon.get("/api/quarantine/batches")).status()).toBe(401);
  expect((await anon.get("/api/quarantine/records")).status()).toBe(401);
  expect((await anon.get("/api/quarantine/reports")).status()).toBe(401);
  await login(page);
  const batchId = randomUUID();
  const saved = await page.request.post("/api/quarantine/batches", {
    data: { item: { id: batchId, name: "API检疫", sources: [{ id: "source", supplier: "供应商", species: "小鼠" }] } },
  });
  expect(saved.ok()).toBe(true);
  const batch = (await saved.json()).item;
  expect((await anon.get(`/api/quarantine/batches/${batchId}/activity`)).status()).toBe(401);
  await anon.dispose();
  const response = await page.request.post("/api/quarantine/tests", {
    data: {
      item: {
        id: randomUUID(),
        batchId,
        method: "parasite",
        samplingDate: "2026-09-02",
        testDate: "2026-09-03",
        conclusion: "抽检无异常",
        samples: [{ id: "s", number: "1", material: "皮毛", poolCount: 1, portionCount: 2, sourceIds: ["source"] }],
        projects: [{ id: "p", name: "体外寄生虫", sampleIds: ["s"], results: { s: "negative" }, wells: {} }],
      },
    },
  });
  expect(response.ok()).toBe(true);
  const record = (await response.json()).item;
  const conflict = await page.request.put(`/api/quarantine/tests/${record.id}`, {
    data: { item: record, expectedUpdatedAt: "stale" },
  });
  expect(conflict.status()).toBe(409);
  const issued = await page.request.post(`/api/quarantine/tests/${record.id}/issue`, {
    data: { expectedUpdatedAt: record.updatedAt, expectedBatchUpdatedAt: batch.updatedAt },
  });
  expect(issued.ok()).toBe(true);
  const report = (await issued.json()).item;
  const download = await page.request.get(`/api/quarantine/reports/${report.id}`);
  expect(download.headers()["content-type"]).toContain("application/pdf");
  expect((await download.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const detail = await (await page.request.get(`/api/quarantine/batches/${batchId}`)).json();
  expect(detail.reports).toHaveLength(1);
  expect(detail.tests[0].state).toBe("issued");
  const correction = await page.request.post(`/api/quarantine/tests/${record.id}/correction`, {
    data: { id: randomUUID(), expectedUpdatedAt: detail.tests[0].updatedAt },
  });
  expect(correction.ok()).toBe(true);
  const audits = await page.request.get("/api/audit-events?limit=100");
  expect(JSON.stringify(await audits.json())).toContain("quarantine.report_issued");
});

test("room administrator without assigned rooms can manage quarantine", async ({ page, browser }) => {
  await login(page);
  const username = `quarantine-${randomUUID()}`;
  const created = await page.request.post("/api/users", {
    data: { username, password: "Quarantine-test-123", displayName: "普通检测员", role: "room_admin", roomIds: [] },
  });
  expect(created.ok()).toBe(true);
  const context = await browser.newContext();
  const regular = await context.newPage();
  await mockReleaseAnnouncements(regular);
  await regular.goto("/app");
  await regular.getByLabel("用户名", { exact: true }).fill(username);
  await regular.getByLabel("密码", { exact: true }).fill("Quarantine-test-123");
  await regular.getByRole("button", { name: "登录", exact: true }).click();
  await openNavigationEntry(regular, "检疫管理", "检疫批次");
  await expect(regular.getByRole("button", { name: "新建检疫批次", exact: true })).toBeVisible();
  const regularBatchId = randomUUID();
  const saved = await regular.request.post("/api/quarantine/batches", {
    data: {
      item: {
        id: regularBatchId,
        name: `普通账号检疫-${regularBatchId}`,
        sources: [{ id: "source", supplier: "哨兵鼠供应商", species: "大鼠" }],
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  for (const path of [
    "/api/quarantine/records",
    "/api/quarantine/reports",
    `/api/quarantine/batches/${regularBatchId}/activity`,
  ]) {
    expect((await regular.request.get(path)).ok()).toBe(true);
  }
  await context.close();
});

test("quarantine batch workspace provides create, edit and guarded delete actions", async ({ page }) => {
  await login(page);
  const batchId = randomUUID();
  const batchName = `批次维护-${batchId}`;
  const created = await page.request.post("/api/quarantine/batches", {
    data: {
      item: {
        id: batchId,
        name: batchName,
        sources: [{ id: "manual", supplier: "哨兵鼠供应商", species: "小鼠" }],
      },
    },
  });
  expect(created.ok()).toBe(true);
  await openNavigationEntry(page, "检疫管理", "检疫批次");
  await expect(page.getByRole("tab", { name: "待检疫列表", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "检疫批次列表", exact: true }).click();
  let row = page.getByRole("row").filter({ hasText: batchName });
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "检疫批次编号", exact: true })).toHaveValue(batchName);
  await expect(page.getByRole("combobox", { name: "手工供应商" })).toBeHidden();
  await page.getByText("手工补充来源（哨兵鼠等）", { exact: true }).click();
  await expect(page.getByRole("combobox", { name: "手工供应商" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "异常处理说明" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "检疫最终结论" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "检疫批次备注" }).fill("批次建立备注");
  await page.getByRole("button", { name: "保存检疫批次", exact: true }).click();
  await page.getByRole("tab", { name: "批次备注", exact: true }).click();
  await expect(page.getByText("批次建立备注", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回列表", exact: true }).click();
  row = page.getByRole("row").filter({ hasText: batchName });
  await row.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除检疫批次" });
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByText("检疫批次已删除", { exact: true })).toBeVisible();
  await expect(row).toBeHidden();
});

test("received animals flow through pool, covered cohort and manual completion", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await login(page);
  await ensureTestInfrastructure(page);
  const suffix = randomUUID();
  const intakeIds = [`intake-a-${suffix}`, `intake-b-${suffix}`];
  for (const intakeId of intakeIds) {
    const created = await page.request.post("/api/intake-batches", {
      data: {
        item: {
          id: intakeId,
          batchNo: intakeId,
          receiverName: "系统管理员",
          status: "pending_print",
          iacuc: "Z2026001",
          supplier: "广东药康",
          pi: "检疫测试课题组",
          owner: "检测员",
          roomName: "8014",
          intakeDate: "2026-09-09",
          quantity: 5,
          finalCardCount: 1,
          suggestedCardCount: 1,
          species: "mouse",
          strainStandard: "C57BL/6J",
          cards: [],
        },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
  }
  let pool = await (await page.request.get("/api/quarantine/sources?limit=200")).json();
  expect(pool.items.some((i: { id: string }) => intakeIds.includes(i.id))).toBe(false);
  expect((await page.request.post("/api/intake-batches/mark-printed", { data: { ids: intakeIds } })).ok()).toBe(true);
  for (const intakeId of intakeIds) {
    const received = await page.request.post(`/api/intake-batches/${intakeId}/confirm-receipt`, {
      data: { actualReceiptDate: "2026-09-09", cardCount: 1 },
    });
    expect(received.ok(), await received.text()).toBe(true);
  }
  await openNavigationEntry(page, "检疫管理", "检疫批次");
  for (const intakeId of intakeIds) {
    const row = page.getByRole("row").filter({ hasText: intakeId });
    await expect(row).toContainText("C57BL/6J");
    await expect(row).toContainText("小鼠");
    await expect(row).not.toContainText("mouse");
    await expect(row).toContainText("待检疫");
    await row.getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "用所选动物新建检疫批次（2）" }).click();
  const batchNumberInput = page.getByRole("textbox", { name: "检疫批次编号", exact: true });
  await expect(batchNumberInput).toHaveValue(/^B\d{8}$/);
  const batchNumber = await batchNumberInput.inputValue();
  await expect(page.getByRole("button", { name: "移除", exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "保存检疫批次", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: "确认检疫完成", exact: true })).toBeDisabled();
  const batches = await (
    await page.request.get(`/api/quarantine/batches?search=${encodeURIComponent(batchNumber)}`)
  ).json();
  const batch = batches.items[0];
  pool = await (await page.request.get("/api/quarantine/sources?limit=200")).json();
  expect(pool.items.some((i: { id: string }) => intakeIds.includes(i.id))).toBe(false);
  for (const method of ["parasite", "elisa_mouse", "pcr"]) {
    const saved = await page.request.post("/api/quarantine/tests", {
      data: {
        item: {
          id: randomUUID(),
          batchId: batch.id,
          method,
          samplingDate: "2026-09-09",
          testDate: "2026-09-09",
          conclusion: "抽检无异常",
          samples: [
            {
              id: "s",
              number: "1",
              material: "检测材料",
              poolCount: 1,
              portionCount: 2,
              sourceIds: [batch.sources[0].id],
            },
          ],
          projects: [
            {
              id: "p",
              name: "检测项目",
              kit: "试剂盒",
              lot: "lot",
              nc: "negative",
              pc: "positive",
              sampleIds: ["s"],
              results: { s: "negative" },
              wells: {},
            },
          ],
        },
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const t = (await saved.json()).item;
    const issued = await page.request.post(`/api/quarantine/tests/${t.id}/issue`, {
      data: { expectedUpdatedAt: t.updatedAt, expectedBatchUpdatedAt: batch.updatedAt },
    });
    expect(issued.ok(), await issued.text()).toBe(true);
  }
  await page.reload();
  await openNavigationEntry(page, "检疫管理", "检疫批次");
  await page.getByRole("tab", { name: "检疫批次列表", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: batchNumber })
    .getByRole("button", { name: "查看", exact: true })
    .click();
  await page.getByRole("button", { name: "填写检疫结论", exact: true }).click();
  await page.getByRole("textbox", { name: "检疫最终结论" }).fill("所属检疫批次抽检无异常");
  await page.getByRole("button", { name: "保存检疫结论", exact: true }).click();
  await page.getByRole("button", { name: "确认检疫完成", exact: true }).click();
  await page.getByRole("button", { name: "确认整批已检疫", exact: true }).click();
  await expect(page.getByText("整批已检疫 · 确认人：系统管理员")).toBeVisible();
  const detail = await (await page.request.get(`/api/quarantine/batches/${batch.id}`)).json();
  expect(detail.item.completionReportIds).toHaveLength(3);
  expect(detail.tests.every((t: { samples: unknown[] }) => t.samples.length === 1)).toBe(true);
  const receivedList = await (await page.request.get("/api/intake-batches?limit=200")).json();
  for (const intakeId of intakeIds) {
    const animal = receivedList.items.find((i: { id: string }) => i.id === intakeId);
    expect(animal.status).toBe("received");
    expect(animal.quarantineStatus).toBe("已检疫");
  }
  expect(JSON.stringify(await (await page.request.get("/api/audit-events?limit=100")).json())).toContain(
    "quarantine.batch_completed",
  );
  await expect(page.getByText("所属检疫批次抽检无异常", { exact: true }).first()).toBeVisible();
  await openNavigationEntry(page, "笼卡管理", "待接收批次");
  await page.getByRole("button", { name: "筛选批次编号", exact: true }).click();
  const intakeFilter = page.getByRole("group", { name: "筛选批次编号选项", exact: true });
  await intakeFilter.getByRole("searchbox").fill(intakeIds[1]);
  await expect(intakeFilter.getByText("没有匹配的筛选项，请调整搜索内容。", { exact: true })).toBeVisible();
  await intakeFilter.getByRole("button", { name: "完成", exact: true }).click();
  await expect(intakeFilter).toBeHidden();

  // Received animals leave the pending list. Their issued versions remain in the report ledger.
  await openNavigationEntry(page, "检疫管理", "检疫报告");
  const search = page.getByRole("searchbox", { name: "搜索检测记录" });
  await search.fill(batch.name);
  await search.press("Enter");
  const reports = page.getByRole("region", { name: "检疫报告", exact: true });
  for (const width of [1440, 1180, 760, 844, 390]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 900 });
    const records = reports.getByRole(width < 768 ? "article" : "row").filter({ hasText: batch.name });
    await expect(records).toHaveCount(3);
    await expect(records.getByText("第 1 版", { exact: true })).toHaveCount(3);
    await expect(records.getByRole("button", { name: "查看报告", exact: true }).first()).toBeVisible();
    const metrics = await reports.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      overflow: el.scrollWidth > el.clientWidth,
      gap: getComputedStyle(el).gap,
    }));
    expect(metrics.overflow).toBe(false);
    expect(metrics.width).toBeLessThanOrEqual(width);
    await testInfo.attach(`reports-style-${width}`, { body: JSON.stringify(metrics), contentType: "application/json" });
    await page.screenshot({
      path: testInfo.outputPath(`completed-reports-${width}.png`),
      fullPage: true,
      animations: "disabled",
    });
  }
});

async function openReportDraft(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await authenticateAuditAdmin(page, { realAnnouncements: true });
  const batchId = randomUUID();
  const batchName = `ELISA填写-${batchId}`;
  const batchResponse = await page.request.post("/api/quarantine/batches", {
    data: {
      item: {
        id: batchId,
        name: batchName,
        sources: [
          { id: "a", supplier: "江苏集萃", species: "小鼠", pi: "甲组", owner: "张同学" },
          { id: "b", supplier: "江苏集萃", species: "小鼠", pi: "乙组", owner: "李同学" },
        ],
      },
    },
  });
  expect(batchResponse.ok()).toBe(true);
  const recordId = randomUUID();
  const recordResponse = await page.request.post("/api/quarantine/tests", {
    data: {
      item: {
        id: recordId,
        batchId,
        method: "elisa_mouse",
        reportFormVersion: 2,
        reportMaterial: "血清",
        reportSpecimenState: "液体",
        samplingDate: "2026-09-02",
        testDate: "2026-09-03",
        samples: [
          {
            id: "s",
            number: "1",
            material: "血清",
            specimenState: "液体",
            sourceIds: ["a"],
            poolCount: 1,
            portionCount: 1,
          },
        ],
        projects: ["MHV", "SV"].map((name) => ({
          id: name,
          name,
          kit: `${name}试剂盒`,
          lot: "LOT1",
          sampleIds: ["s"],
          results: { s: "negative" },
          nc: "negative",
          pc: "positive",
          wells: {},
        })),
      },
    },
  });
  expect(recordResponse.ok()).toBe(true);
  const [records] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/quarantine/records"),
    openAuditWorkspace(page, "quarantine-elisa"),
  ]);
  expect(records.ok()).toBe(true);
  const openRecord = page
    .getByRole("row")
    .filter({ hasText: batchName })
    .first()
    .getByRole("button", { name: "查看检测记录" });
  await expect(openRecord).toBeVisible();
  await openRecord.press("Enter");
  // Opening a batch with a single draft already selects that record.
  await expect(page.getByRole("tab", { name: "ELISA检测（小鼠） · 2026-09-03 · 草稿", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "编辑检测", exact: true }).press("Enter");
  return batchId;
}

async function linkAdditionalSource(page: Page) {
  const source = page.getByRole("combobox", { name: "混样来源 1", exact: true });
  await source.click();
  const dropdown = page.locator(".ant-select-dropdown").filter({ visible: true });
  await expect(dropdown).not.toContainText("江苏集萃");
  await dropdown.getByText("乙组李同学", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("1样（2份血清）", { exact: true })).toBeVisible();
}

test(
  "quarantine draft filters already assigned sources and restores choices after row removal",
  compatibilityCase("quarantine-source-choices"),
  async ({ page }) => {
    await openReportDraft(page);
    await page.getByRole("button", { name: "添加样本", exact: true }).press("Enter");
    const secondSource = page.getByRole("combobox", { name: "混样来源 2", exact: true });
    await secondSource.click();
    const secondDropdown = page.locator(".ant-select-dropdown").filter({ visible: true });
    await expect(secondDropdown).not.toContainText("甲组张同学");
    await expect(secondDropdown).toContainText("乙组李同学");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "删除样本", exact: true }).last().click();
    const deleteSampleDialog = page.getByRole("dialog", { name: "删除此实验组？", exact: true });
    await expect(deleteSampleDialog).toBeVisible();
    await expect(deleteSampleDialog).not.toHaveClass(/ant-zoom-(?:appear|enter)/);
    await deleteSampleDialog.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(deleteSampleDialog).toBeHidden();
    await expect(secondSource).toHaveCount(0);
    await linkAdditionalSource(page);
  },
);

test(
  "ELISA report form links sources, symbols and multi-project image metadata",
  compatibilityCase("elisa-report"),
  async ({ page }, testInfo) => {
    const batchId = await openReportDraft(page);
    await linkAdditionalSource(page);
    await expect(page.getByRole("textbox", { name: "结果判定", exact: true })).toHaveCount(0);
    await page.getByRole("combobox", { name: "MHV 1 判定", exact: true }).click();
    await expect(
      page.locator(".ant-select-dropdown").filter({ visible: true }).locator(".ant-select-item-option-content"),
    ).toHaveText(["/", "-", "＋", "±"]);
    await page.keyboard.press("Escape");
    const projects = page.getByRole("combobox", { name: "附件检测项目", exact: true });
    await projects.click();
    await page
      .locator(".ant-select-dropdown")
      .filter({ visible: true })
      .locator(".ant-select-item-option-content")
      .filter({ hasText: /^MHV$/ })
      .click();
    await page
      .locator(".ant-select-dropdown")
      .filter({ visible: true })
      .locator(".ant-select-item-option-content")
      .filter({ hasText: /^SV$/ })
      .click();
    await page.keyboard.press("Escape");
    await expect(page.locator('input[type="file"]')).toHaveAttribute("accept", /\.tif/);
    await page.locator('input[type="file"]').setInputFiles({
      name: "gel.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
    await expect(page.getByRole("textbox", { name: "gel.png 图注" })).toBeVisible();
    await page.getByRole("textbox", { name: "gel.png 图注" }).fill("MHV和SV原始读数");
    const saveCaption = page.getByRole("button", { name: "保存图片信息" });
    await expect(saveCaption).toBeEnabled();
    await saveCaption.press("Enter");
    await expect
      .poll(async () => {
        const detail = await (await page.request.get(`/api/quarantine/batches/${batchId}`)).json();
        return {
          caption: detail.attachments[0]?.caption,
          projectIds: detail.attachments[0]?.projectIds,
          portionCount: detail.tests[0].samples[0].portionCount,
        };
      })
      .toEqual({ caption: "MHV和SV原始读数", projectIds: ["MHV", "SV"], portionCount: 2 });
    await expect(page.getByRole("img", { name: "MHV和SV原始读数", exact: true })).toHaveJSProperty("naturalWidth", 1);
    await page.screenshot({ path: testInfo.outputPath("elisa-record.png"), fullPage: true });
    await page.getByRole("button", { name: "保存检测草稿" }).press("Enter");
    const back = page.getByRole("button", { name: "返回批次" });
    await expect(back).toBeEnabled();
    await back.press("Enter");
    await page.getByRole("button", { name: "出具报告", exact: true }).press("Enter");
    const issuing = page.waitForResponse(
      (response) => response.url().endsWith("/issue") && response.request().method() === "POST",
    );
    await page.getByRole("dialog").getByRole("button", { name: "确认出具" }).click();
    expect((await issuing).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "创建更正草稿" })).toBeVisible();
  },
);
