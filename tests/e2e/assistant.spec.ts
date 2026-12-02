import type { AssistantAnswer, AssistantFeeMonth } from "../../src/contracts/assistant";
import { ensureTestInfrastructure, expect, test } from "./fixtures";

test("administrator opens the assistant, queries business data and locates a slot", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/app");
  await ensureTestInfrastructure(page);

  // Substitute the external model's plan. Use the real authorized query API for
  // the result and its navigation identifiers.
  await page.route("**/api/assistant/ask", async (route) => {
    expect(route.request().postDataJSON().question).toBe("8014 饲养间有哪些空笼位？");
    const response = await page.request.post("/api/assistant/query", {
      data: {
        dataset: "slots",
        select: ["room.name", "rack.name", "id"],
        filters: [
          { field: "roomId", op: "eq", value: "room-e2e-8014" },
          { field: "available", op: "eq", value: true },
        ],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await route.fulfill({ json: { answer: "查询结果如下。", results: [await response.json()] } });
  });

  const launch = page.getByRole("button", { name: "打开 CageLedger 助手" });
  await launch.click();
  const assistant = page.getByRole("dialog", { name: "CageLedger 助手" });
  await expect(assistant).toBeVisible();
  await assistant.getByRole("textbox", { name: "业务查询问题" }).fill("8014 饲养间有哪些空笼位？");
  await assistant.getByRole("button", { name: "查询", exact: true }).click();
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
  await expect(draft.getByRole("textbox", { name: "问题描述" })).toHaveValue("");
});
