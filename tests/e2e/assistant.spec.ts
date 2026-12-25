import type { AssistantAnswer, AssistantContext, AssistantFeeMonth } from "../../src/contracts/assistant";
import { ensureTestInfrastructure, expect, seedTestInfrastructure, test } from "./fixtures";

test("administrator opens the assistant, queries business data and locates a slot", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);

  // Substitute the external model's plan. Use the real authorized query API for
  // the result and its navigation identifiers.
  let secondPageReference = "";
  await page.route("**/api/assistant/ask", async (route) => {
    const body = route.request().postDataJSON();
    if (body.question === "这页第一条在哪个笼架？" || body.question === "这条在哪个房间？") {
      expect(body.record).toEqual(
        body.question.startsWith("这页") ? { token: secondPageReference } : { token: secondPageReference, row: 1 },
      );
      await route.fulfill({ json: { answer: "已核对本页所指记录", results: [] } });
      return;
    }
    if (body.question === "这里还有几个空笼位？") {
      expect(body.roomId).toBe("room-e2e-8014");
      const response = await page.request.post("/api/assistant/query", {
        data: {
          dataset: "slots",
          filters: [
            { field: "roomId", op: "eq", value: body.roomId },
            { field: "available", op: "eq", value: true },
          ],
          metrics: [{ op: "count", as: "free" }],
        },
      });
      await expect(response).toBeOK();
      const result = await response.json();
      await route.fulfill({ json: { answer: `所选饲养间有 ${result.rows[0].free} 个空笼位。`, results: [] } });
      return;
    }
    expect(body.question).toBe("8014 饲养间有哪些空笼位？");
    const response = await page.request.post("/api/assistant/query", {
      data: {
        dataset: "slots",
        select: ["room.name", "rack.name", "id"],
        filters: [
          { field: "roomId", op: "eq", value: "room-e2e-8014" },
          { field: "available", op: "eq", value: true },
        ],
        limit: 1,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await route.fulfill({ json: { answer: "查询结果如下。", results: [await response.json()] } });
  });

  const launch = page.getByRole("button", { name: "打开 CageLedger 助手" });
  await launch.hover();
  await expect(page.getByRole("tooltip", { name: "CageLedger 助手" })).toBeVisible();
  await launch.press("Enter");
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  await expect(assistant).toBeVisible();
  await expect(page.getByRole("tooltip", { name: "CageLedger 助手" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(assistant).toBeHidden();
  await expect(launch).toBeFocused();
  await launch.click();
  await assistant.getByRole("textbox", { name: "业务查询问题" }).fill("8014 饲养间有哪些空笼位？");
  await assistant.getByRole("button", { name: "查询", exact: true }).click();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a01" })).toBeVisible();
  const previous = assistant.getByRole("button", { name: "上一页", exact: true });
  const next = assistant.getByRole("button", { name: "下一页", exact: true });
  await expect(previous).toBeDisabled();
  const pageResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/assistant/query/page",
  );
  await next.click();
  secondPageReference = (await (await pageResponse).json()).reference;
  expect(secondPageReference).toBeTruthy();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a02" })).toBeVisible();
  await expect(next).toBeDisabled();
  const input = assistant.getByRole("textbox", { name: "业务查询问题" });
  await input.fill("这页第一条在哪个笼架？");
  await input.press("Enter");
  await expect(assistant.getByText("已核对本页所指记录")).toHaveCount(1);
  await assistant.getByRole("button", { name: "追问本页第 1 条" }).click();
  await expect(input).toBeFocused();
  await input.fill("这条在哪个房间？");
  await input.press("Enter");
  await expect(assistant.getByText("已核对本页所指记录")).toHaveCount(2);
  await previous.click();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a01" })).toBeVisible();

  await assistant
    .getByRole("row")
    .filter({ hasText: "slot-e2e-8014-a01" })
    .getByRole("button", { name: "定位记录" })
    .click();
  await expect(assistant).not.toBeVisible();
  await expect(page.getByRole("heading", { name: /编辑笼位 8014-01-A1/ })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  await launch.click();
  await expect(assistant.getByRole("cell", { name: "slot-e2e-8014-a01" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(assistant).toBeVisible();
  await expect.poll(async () => (await assistant.boundingBox())?.width ?? Infinity).toBeLessThanOrEqual(390);
  await expect(next).toHaveCSS("min-height", "44px");
  await expect(assistant.getByText(/当前饲养间 · .*8014/)).toBeVisible();
  await input.fill("这里还有几个空笼位？");
  await input.press("Enter");
  await expect(assistant.getByText("所选饲养间有 2 个空笼位。")).toBeVisible();
  await assistant.getByLabel("移除当前饲养间").click();
  await expect(assistant.getByLabel("移除当前饲养间")).toHaveCount(0);
});

test("mobile assistant shows the fee subtotal, continues the scope and opens a clean feedback draft", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  const months = ["2026-10", "2026-11"];
  const rows: AssistantFeeMonth[] = [
    { month: months[0], grossAmount: 250, supportAmount: 50, payableAmount: 200, status: "ready", source: "live" },
    {
      month: months[1],
      grossAmount: null,
      supportAmount: null,
      payableAmount: null,
      status: "no_record",
      source: null,
    },
  ];
  const feeAnswer = (onlyOctober: boolean): AssistantAnswer => {
    const selected = onlyOctober ? months.slice(0, 1) : months;
    const amount = (value: number) => ({
      knownSubtotal: value,
      completeTotal: onlyOctober ? value : null,
      knownMonths: 1,
    });
    return {
      requestId: onlyOctober ? "fedcba9876543210" : "0123456789abcdef",
      answer: "饲养费汇总",
      results: [],
      context: { kind: "feeding_fee", person: "张三", months: selected },
      followUps: onlyOctober ? [] : [{ label: "只看 2026-10", action: { month: months[0] } }],
      summary: {
        kind: "feeding_fee",
        person: "张三",
        period: { months: selected, asOf: "2026-12-02", cutoff: null },
        groups: [
          {
            pi: "张三",
            rows: onlyOctober ? rows.slice(0, 1) : rows,
            coverage: {
              requestedMonths: selected.length,
              recordedMonths: 1,
              frozenMonths: 0,
              liveMonths: 1,
              noRecordMonths: onlyOctober ? 0 : 1,
              errorMonths: 0,
            },
            amounts: { grossAmount: amount(250), supportAmount: amount(50), payableAmount: amount(200) },
          },
        ],
      },
    };
  };
  let finishFirstQuery: () => void = () => {};
  const firstQuery = new Promise<void>((resolve) => {
    finishFirstQuery = resolve;
  });
  await page.route("**/api/assistant/ask", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action) {
      expect(body.action).toEqual({ month: "2026-10" });
      expect(body.context).toEqual({ kind: "feeding_fee", person: "张三", months });
    } else {
      expect(body.question).toBe("张三 2026 年 10 月到 11 月的饲养费？");
      await firstQuery;
    }
    await route.fulfill({ json: feeAnswer(Boolean(body.action)) });
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  const question = assistant.getByRole("textbox", { name: "业务查询问题" });
  await question.fill("张三 2026 年 10 月到 11 月的饲养费？");
  await assistant.getByRole("button", { name: "查询", exact: true }).click();
  await expect(assistant.getByText("正在查询", { exact: true })).toBeVisible();
  await expect(question).toBeDisabled();
  finishFirstQuery();
  await expect(assistant.getByRole("heading", { name: "张三的饲养费" })).toBeInViewport();
  await expect(assistant.getByText(/11\s*月无记录/)).toBeVisible();
  await expect(assistant.getByText("完整合计待确认。")).toBeVisible();
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1180, height: 820 },
    { width: 760, height: 850 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        assistant.evaluate((drawer) => {
          const body = drawer.querySelector(".ant-drawer-body") as HTMLElement;
          const metrics = body.querySelector("dl") as HTMLElement;
          const style = getComputedStyle(metrics);
          return {
            overflow: body.scrollWidth > body.clientWidth + 1,
            display: style.display,
            hasTracks: style.gridTemplateColumns !== "none",
          };
        }),
      )
      .toEqual({ overflow: false, display: "grid", hasTracks: true });
    await expect(assistant.getByText("完整合计待确认。")).toBeInViewport();
    await expect(assistant.locator('[aria-label="本次查询金额"]').getByText("¥250.00")).toBeInViewport();
    await assistant.screenshot({
      path: testInfo.outputPath(`assistant-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(question).toHaveCSS("font-size", "16px");
  const details = assistant.getByRole("button", { name: "逐月明细" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");

  await assistant.getByRole("button", { name: "只看 2026-10" }).click();
  const summaries = assistant.getByRole("heading", { name: "张三的饲养费" });
  await expect(summaries).toHaveCount(2);
  await expect(summaries.last()).toBeInViewport();
  await assistant.getByRole("button", { name: "反馈此回答" }).last().click();
  const draft = page.getByRole("dialog", { name: "提交反馈" });
  await expect(draft).toBeVisible();
  await expect(draft.getByText("fedcba9876543210", { exact: true })).toBeVisible();
  await expect(draft.getByRole("textbox", { name: "问题描述" })).toHaveValue("");
  await expect(draft.getByRole("checkbox", { name: "附带助手上下文" })).toBeChecked();
  const assistantContext = draft.getByRole("textbox", { name: "助手上下文" });
  await expect(assistantContext).toHaveValue(
    "上一问\n张三 2026 年 10 月到 11 月的饲养费？\n\n本轮提问\n只看 2026-10\n\n查询范围\n项目负责人 张三 · 2026-10\n\n回答摘要\n张三 · 产生饲养费 ¥250.00",
  );
  const submittedContext = await assistantContext.inputValue();
  await draft.getByRole("textbox", { name: "标题" }).fill("助手查询反馈测试");
  await draft.getByRole("textbox", { name: "问题描述" }).fill("请核对汇总显示。");
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/feedback") && response.request().method() === "POST",
  );
  await draft.getByRole("button", { name: "提交", exact: true }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  const { item } = await response.json();
  const detailsResponse = await page.request.get(`/api/feedback/${item.id}`);
  expect(detailsResponse.ok()).toBe(true);
  const detail = await detailsResponse.json();
  expect(detail.item.environment.assistantRequestId).toBe("fedcba9876543210");
  expect(detail.item.description).toBe("请核对汇总显示。");
  expect(detail.assistantContext).toBe(submittedContext);
  expect(detail.diagnostics).toBeNull();
});

test("mobile assistant clarifies the animal data source and keeps the same principal and species while switching", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);

  const question = "王小明组目前养了多少只兔子";
  const scope: AssistantContext = { kind: "current_animals", person: "王小明", species: "rabbit" };
  const cageScope = { ...scope, source: "cage_map" as const };
  const clarification: AssistantAnswer = {
    answer: "请选择数据来源。",
    textFormat: "markdown",
    clarification: {
      title: "按哪个来源统计动物数量？",
      description: "- **笼位图**　按当前在用笼位的登记只数统计。\n- **数量统计表**　按最近保存的数量统计表结余统计。",
    },
    context: scope,
    followUps: [
      { label: "按笼位图", action: { source: "cage_map" } },
      { label: "按数量统计表", action: { source: "quantity_sheets" } },
    ],
    results: [],
  };
  const fromCages: AssistantAnswer = {
    answer: "当前在养按在用笼位的登记只数统计。",
    summary: {
      kind: "current_animals",
      source: "cage_map",
      person: "王小明",
      species: "兔",
      period: { asOf: "2026-12-02" },
      groups: [{ pi: "王小明", activeCages: 5, missingCages: 1, recordedAnimals: 11 }],
    },
    context: cageScope,
    followUps: [{ label: "按数量统计表", action: { source: "quantity_sheets" } }],
    results: [],
  };
  const emptyLedger: AssistantAnswer = {
    answer: "没有查到所选日期的数量统计表记录。",
    summary: {
      kind: "current_animals",
      source: "quantity_sheets",
      person: "王小明",
      species: "兔",
      period: { asOf: "2026-12-02" },
      groups: [],
    },
    context: { ...scope, source: "quantity_sheets" },
    results: [
      { dataset: "quantity_rows", label: "数量表变动明细", grain: "记录", columns: [], rows: [], nextOffset: null },
    ],
  };
  await page.route("**/api/assistant/ask", async (route) => {
    const body = route.request().postDataJSON();
    if (!body.action) {
      expect(body).toEqual({ question, history: [], pageSize: 10 });
      await route.fulfill({ json: clarification });
    } else if (body.action.source === "cage_map") {
      expect(body).toEqual({
        question: "按笼位图",
        pageSize: 10,
        history: [{ role: "user", content: question }],
        context: scope,
        action: { source: "cage_map" },
      });
      await route.fulfill({ json: fromCages });
    } else {
      expect(body).toEqual({
        question: "按数量统计表",
        pageSize: 10,
        history: [{ role: "user", content: question }],
        context: cageScope,
        action: { source: "quantity_sheets" },
      });
      await route.fulfill({ json: emptyLedger });
    }
  });

  await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  await assistant.getByRole("textbox", { name: "业务查询问题" }).fill(question);
  await assistant.getByRole("button", { name: "查询", exact: true }).click();

  await expect(assistant.getByRole("heading", { name: "按哪个来源统计动物数量？" })).toBeInViewport();
  await expect(assistant.getByRole("listitem")).toHaveCount(2);
  await expect(assistant.locator("strong").filter({ hasText: /^笼位图$/ })).toBeInViewport();
  const cageChoice = assistant.getByRole("button", { name: "按笼位图" });
  const ledgerChoice = assistant.getByRole("button", { name: "按数量统计表" });
  await expect(ledgerChoice).toBeInViewport();
  await expect(ledgerChoice).toHaveCSS("min-height", "44px");
  await assistant.screenshot({
    path: testInfo.outputPath("assistant-source-choice-mobile.png"),
    animations: "disabled",
  });
  await cageChoice.click();
  await expect(assistant.getByRole("heading", { name: "王小明的当前在养数量" })).toBeInViewport();
  await expect(assistant.getByText("数据来源 笼位图")).toBeInViewport();
  await expect(assistant.getByText("11 只")).toBeVisible();

  await assistant.getByRole("button", { name: "按数量统计表", exact: true }).last().click();
  await expect(assistant.getByRole("heading", { name: "王小明的动物数量" })).toBeInViewport();
  await expect(assistant.getByText("数据来源 数量统计表")).toBeInViewport();
  await expect(assistant.getByText("未查到符合范围的数量统计表记录。")).toBeVisible();
  await expect(assistant.getByText("数量表变动明细")).toHaveCount(0);
});

test("mobile assistant queries the previous fee period after an empty answer", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  const calendar = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    })
      .formatToParts(new Date())
      .map(({ type, value }) => [type, Number(value)]),
  );
  const dateAt = (offset: number, day = 1) =>
    new Date(Date.UTC(calendar.year, calendar.month - 1 + offset, day)).toISOString().slice(0, 10);
  const asOf = dateAt(0, calendar.day);
  const firstMonth = dateAt(-1).slice(0, 7);
  const secondMonth = dateAt(-2).slice(0, 7);
  const [year, month] = secondMonth.split("-");
  const question = "张三上个月饲养费多少钱？";
  const context: AssistantContext = { kind: "feeding_fee", person: "张三", months: [firstMonth] };
  const initial: AssistantAnswer = {
    answer: "饲养费汇总",
    results: [],
    context,
    summary: {
      kind: "feeding_fee",
      person: "张三",
      period: { months: [firstMonth], asOf, cutoff: null },
      groups: [],
    },
  };
  // Replace the first request's external plan and use the real local follow-up route thereafter.
  await page.route(
    "**/api/assistant/ask",
    async (route) => {
      expect(route.request().postDataJSON()).toEqual({ question, history: [], pageSize: 10 });
      await route.fulfill({ json: initial });
    },
    { times: 1 },
  );
  await page.goto("/app");
  await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  const submit = async (text: string) => {
    await assistant.getByRole("textbox", { name: "业务查询问题" }).fill(text);
    await assistant.getByRole("button", { name: "查询", exact: true }).click();
  };
  await submit(question);
  await expect(assistant.getByText("未查到所选月份的饲养费记录。", { exact: true })).toBeVisible();
  const followUp = "上上个月呢";
  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/assistant/ask") && response.request().postDataJSON().question === followUp,
  );
  await submit(followUp);
  const response = await answer;
  expect(response.ok()).toBe(true);
  const followUpRequest = {
    question: followUp,
    pageSize: 10,
    context,
    history: [{ role: "user", content: question }],
  };
  expect(response.request().postDataJSON()).toEqual(followUpRequest);
  expect(response.headers()["content-type"]).toContain("application/x-ndjson");
  await expect(assistant.getByRole("heading", { name: "张三的饲养费" })).toHaveCount(2);
  await expect(assistant.getByText(`${year} 年 ${Number(month)} 月`, { exact: true })).toBeInViewport();

  // The browser consumes the stream incrementally. Inspect the complete wire format with the API client.
  const stream = await page.request.post("/api/assistant/ask", {
    data: followUpRequest,
    headers: { Accept: "application/x-ndjson" },
  });
  const body = await stream.text();
  expect(stream.ok(), body).toBe(true);
  const events = body
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(events[0]).toMatchObject({ type: "progress", stage: "resolve_question" });
  expect(events).toContainEqual(expect.objectContaining({ type: "progress", stage: "read_billing" }));
  expect(events.at(-1)).toMatchObject({
    type: "answer",
    answer: {
      context: { ...context, months: [secondMonth] },
      summary: { person: "张三", period: { months: [secondMonth] } },
    },
  });
  await assistant.screenshot({
    path: testInfo.outputPath("assistant-fee-month-follow-up.png"),
    animations: "disabled",
  });
});

test("mobile assistant queries active cages by experiment owner", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);
  const id = "occupancy-e2e-assistant-owner";
  const occupancy = await page.request.post("/api/occupancies", {
    data: {
      item: {
        id,
        slotId: "slot-e2e-8014-a01",
        status: "active",
        pi: "许明理",
        owner: "魏知新",
        species: "rabbit",
        animalCount: 7,
        iacuc: "E2E-ASSISTANT-OWNER",
        startDate: "2025-01-01",
      },
    },
  });
  expect(occupancy.ok(), await occupancy.text()).toBe(true);
  try {
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
    await assistant
      .getByRole("textbox", { name: "业务查询问题" })
      .fill("按笼位图，实验负责人魏知新目前养了多少只兔子？");
    await assistant.getByRole("button", { name: "查询", exact: true }).click();
    await expect(assistant.getByRole("heading", { name: "魏知新的当前在养数量" })).toBeVisible();
    await expect(assistant.getByText(/ · 实验负责人$/)).toBeVisible();
    await expect(assistant.getByText(/7\s*只/).first()).toBeVisible();
  } finally {
    await page.request.delete(`/api/occupancies/${id}`);
  }
});

test("a room administrator can query another room and finish a historical clarification", async ({ page }) => {
  const credentials = { username: "admin", password: "admin123" };
  await expect(await page.request.post("/api/auth/login", { data: credentials })).toBeOK();
  await seedTestInfrastructure(page.request);
  const username = `assistant-room-user-${Date.now()}`;
  const account = { username, password: "assistant-room-e2e" };
  const created = await page.request.post("/api/users", {
    data: { ...account, role: "room_admin", displayName: "助手测试账号", roomIds: [] },
  });
  await expect(created).toBeOK();
  const { user } = (await created.json()) as { user: { id: string } };
  const sheetId = "assistant-e2e-history-sheet";
  const person = "测例甲";
  const month = "2026-10";
  const roomId = "room-e2e-8014";
  try {
    await expect(
      await page.request.post("/api/quantity-sheets", {
        data: {
          sheet: {
            id: sheetId,
            month,
            roomId,
            roomName: "8014",
            iacuc: "E2E-ASSISTANT-HISTORY",
            pi: person,
            project: "历史结余验收",
            owner: "示例实验员",
            manager: "系统管理员",
            billingUnit: "cage_day",
            animalDetailEnabled: true,
            initialCageCount: 2,
            initialAnimalCount: 9,
            pageCount: 1,
            rows: [{ id: "history-row", date: `${month}-29`, cageCount: 2, animalCount: 9 }],
          },
        },
      }),
    ).toBeOK();
    await expect(await page.request.post("/api/auth/login", { data: account })).toBeOK();
    expect(await (await page.request.get("/api/assistant/access")).json()).toEqual({ canUse: true, dataScope: "all" });
    expect((await page.request.get("/api/assistant/settings")).status()).toBe(403);
    const rooms = await page.request.post("/api/assistant/query", {
      data: { dataset: "rooms", select: ["id"], filters: [{ field: "id", op: "eq", value: roomId }] },
    });
    await expect(rooms).toBeOK();
    expect((await rooms.json()).rows).toEqual([{ id: roomId }]);

    const question = `${person}组10月养了多少小鼠`;
    const context: AssistantContext = {
      kind: "current_animals",
      person,
      personRole: "pi",
      species: "mouse",
      source: "quantity_sheets",
      ledgerPeriod: month,
    };
    const clarification = `要查 ${month} 的哪一天？`;
    const dialogue = { question, clarification };
    await page.route(
      "**/api/assistant/ask",
      async (route) => {
        expect(route.request().postDataJSON().question).toBe(question);
        await route.fulfill({
          json: { answer: clarification, results: [], clarification: { title: clarification }, context, dialogue },
        });
      },
      { times: 1 },
    );
    // The first workspace read belongs to the room administrator, after
    // the separate access, settings and authorized data checks above.
    await page.goto("/app");
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
    const submit = async (text: string) => {
      await assistant.getByRole("textbox", { name: "业务查询问题" }).fill(text);
      await assistant.getByRole("button", { name: "查询", exact: true }).click();
    };
    await submit(question);
    await expect(assistant.getByText(clarification, { exact: true })).toBeVisible();
    const followUp = "10月30日当天的";
    const answer = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/assistant/ask") && response.request().postDataJSON().question === followUp,
    );
    await submit(followUp);
    expect((await answer).request().postDataJSON()).toMatchObject({ context, dialogue });
    await expect(assistant.getByRole("heading", { name: `${person}的动物数量` })).toBeVisible();
    await expect(assistant.getByText(/截至 2026-10-30.*小鼠/)).toBeVisible();
    await expect(assistant.getByText("最近记录日期 2026-10-29", { exact: true })).toBeVisible();
    await expect(assistant.getByText("9 只", { exact: true })).toBeVisible();
    await expect(assistant.getByText("2 笼", { exact: true })).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 860 });
      const evidence = assistant.getByRole("button", { name: "查看依据" });
      if ((await evidence.getAttribute("aria-expanded")) !== "true") await evidence.click();
      const note = assistant.getByLabel("分项依据").getByRole("listitem").filter({ hasText: "数量统计表动物只数" });
      await expect(note).toContainText(month);
      await expect(note).toContainText("单位 只");
      await note.getByRole("button", { name: "查看数量统计表结余明细" }).click();
      await expect(assistant.getByRole("region", { name: "数量统计表结余明细查询依据" })).toBeFocused();
      await note.scrollIntoViewIfNeeded();
      await assistant.screenshot({
        path: test.info().outputPath(`evidence-source-${width}.png`),
        animations: "disabled",
      });
      await note.getByRole("button", { name: "打开原记录" }).click();
      const preview = page.getByRole("dialog", { name: "2026-10 · E2E-ASSISTANT-HISTORY" });
      await expect(preview).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(preview).not.toBeVisible();
      await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    }
    await assistant.getByRole("button", { name: "清空对话" }).click();
    await submit(`${person}组目前养了多少只小鼠`);
    await expect(assistant.getByText("9 只", { exact: true })).toBeVisible();
    await expect(assistant.getByText("数据来源 数量统计表", { exact: true })).toBeVisible();
    await submit("他们组的兔子呢");
    await expect(assistant.getByRole("heading", { name: `${person}的动物数量` })).toHaveCount(2);
    await expect(assistant.getByText("未查到符合范围的数量统计表记录。")).toBeVisible();
  } finally {
    await page.request.post("/api/auth/login", { data: credentials });
    await page.request.delete(`/api/quantity-sheets/${sheetId}`);
    await page.request.delete(`/api/users/${user.id}`);
  }
});

test("mobile assistant answers a mouse headcount and a cage follow-up from two cage-only sheets", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  await page.goto("/app");
  await ensureTestInfrastructure(page);
  const person = "测例乙";
  const sheetIds: string[] = [];
  try {
    for (const cages of [3, 5]) {
      const id = `assistant-cages-only-${cages}`;
      const saved = await page.request.post("/api/quantity-sheets", {
        data: {
          sheet: {
            id,
            month: "2026-11",
            roomId: "room-e2e-8014",
            roomName: "8014",
            pi: person,
            iacuc: `E2E-CAGES-${cages}`,
            project: "登记笼数验收",
            owner: "示例实验员",
            manager: "系统管理员",
            billingUnit: "cage_day",
            animalDetailEnabled: false,
            pageCount: 1,
            rows: [{ id: "closing", date: "2026-11-28", cageCount: cages }],
          },
        },
      });
      await expect(saved).toBeOK();
      sheetIds.push(id);
    }
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
    const input = assistant.getByRole("textbox", { name: "业务查询问题" });
    const submit = assistant.getByRole("button", { name: "查询", exact: true });
    await input.fill(`${person}教授养了多少小鼠？`);
    await submit.click();
    await expect(assistant.getByText("8 笼", { exact: true })).toBeVisible();
    await expect(assistant.getByText("2 张表的只数待核对")).toBeVisible();
    await expect(assistant.getByText("共 2 张数量统计表")).toBeVisible();
    await expect(assistant.getByText("0 只", { exact: true })).toHaveCount(0);
    await expect(assistant.getByRole("term").first()).toHaveText("已登记笼数");
    await assistant.getByRole("heading", { name: `${person}的动物数量` }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("assistant-cage-balance-mobile.png"), animations: "disabled" });
    await input.fill("那有几笼？");
    await submit.click();
    await expect(assistant.getByRole("heading", { name: `${person}的饲养笼数` })).toBeVisible();
    await expect(assistant.getByText("8 笼", { exact: true })).toHaveCount(2);
    await assistant.getByRole("button", { name: "追问本页第 1 条" }).last().click();
    await input.fill("这张表有几笼？");
    await submit.click();
    await expect(assistant.getByText(/所选统计表（E2E-CAGES-3 · 2026-11）已登记 3 笼/)).toBeVisible();
  } finally {
    for (const id of sheetIds) await page.request.delete(`/api/quantity-sheets/${id}`);
  }
});
