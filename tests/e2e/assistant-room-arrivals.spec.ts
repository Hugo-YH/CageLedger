import { expect, test } from "./fixtures";

test("room arrival totals and reception evidence stay connected on desktop and mobile", async ({ page }, testInfo) => {
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  const roomId = "room-e2e-assistant-arrival";
  const batchId = "batch-e2e-assistant-arrival";
  const batchNo = "E2E-ARRIVAL-8103";
  const now = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const date = new Date(now + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7) - 7);
  const receiptDate = date.toISOString().slice(0, 10);

  try {
    await expect(
      await page.request.post("/api/rooms", { data: { item: { id: roomId, name: "8103", facility: "zhujiang" } } }),
    ).toBeOK();
    await expect(
      await page.request.post("/api/intake-batches", {
        data: {
          item: {
            id: batchId,
            batchNo,
            status: "pending_print",
            roomName: "8103",
            iacuc: "Z2026001",
            supplier: "验收供应商",
            pi: "验收负责人",
            owner: "验收实验员",
            receiverName: "系统管理员",
            species: "mouse",
            quantity: 73,
            finalCardCount: 1,
            intakeDate: receiptDate,
            endDate: now,
            cards: [],
          },
        },
      }),
    ).toBeOK();
    await expect(await page.request.post("/api/intake-batches/mark-printed", { data: { ids: [batchId] } })).toBeOK();
    await expect(
      await page.request.post(`/api/intake-batches/${batchId}/confirm-receipt`, {
        data: {
          actualReceiptDate: receiptDate,
          cardCount: 1,
        },
      }),
    ).toBeOK();

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/app");
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const chat = page.getByRole("dialog", { name: "CageLedger 助手" });
    const input = chat.getByRole("textbox", { name: "业务查询问题" });
    await input.fill("8103这周会到多少动物");
    await input.press("Enter");
    const answer = chat.locator(".assistant-conclusion");
    await expect(answer).toContainText(/8103.*已核实\s*1\s*笼/);
    await expect(answer).not.toContainText(/73\s*只/);
    await expect(chat.getByRole("button", { name: "查看依据" })).toHaveAttribute("aria-expanded", "false");
    await expect(chat.getByLabel("待核实事项")).toBeVisible();
    await chat.getByRole("button", { name: "查看依据" }).click();
    await expect(chat.getByText(/按 .*实际接收并分配到该房间/)).toBeVisible();
    const layouts = [];
    for (const viewport of [
      { width: 1280, height: 860 },
      { width: 1180, height: 820 },
      { width: 760, height: 900 },
      { width: 740, height: 390 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const mobile = viewport.width < 768;
      if (mobile) {
        await expect(chat.getByRole("list", { name: /关联接收批次/ })).toContainText(batchNo);
      } else {
        await expect(chat.getByRole("cell", { name: batchNo })).toBeVisible();
      }
      await expect(chat.getByRole("button", { name: "查询", exact: true })).toBeDisabled();
      const geometry = await chat.evaluate((node) => {
        const body = node.querySelector(".ant-drawer-body")!;
        const row = body.querySelector(".assistant-records dl > div, .ant-table tbody tr")!;
        const style = getComputedStyle(row);
        return {
          width: body.clientWidth,
          scrollWidth: body.scrollWidth,
          conclusionSize: getComputedStyle(body.querySelector('.assistant-conclusion [data-ui="markdown-content"]')!)
            .fontSize,
          display: style.display,
          grid: style.gridTemplateColumns,
          columnGap: style.columnGap,
        };
      });
      expect(parseFloat(geometry.conclusionSize)).toBeGreaterThanOrEqual(16);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
      expect(geometry.display).toBe(mobile ? "grid" : "table-row");
      layouts.push({ viewport, ...geometry });
      await page.screenshot({ path: testInfo.outputPath(`arrival-${viewport.width}.png`), animations: "disabled" });
    }
    await testInfo.attach("arrival-layouts", { contentType: "application/json", body: JSON.stringify(layouts) });
    const nextRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/assistant/ask");
    await chat.getByRole("button", { name: "看批次明细" }).click();
    expect((await nextRequest).postDataJSON().arrivalContext.roomId).toBe(roomId);
    await expect(chat.getByRole("list", { name: /关联接收批次/ })).toHaveCount(2);
    await expect(chat.getByRole("list", { name: /关联接收批次/ }).last()).toContainText(batchNo);
    await chat.getByRole("button", { name: "新话题" }).click();
    const newRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/assistant/ask");
    await input.fill("8103 这周会到多少动物？");
    await input.press("Enter");
    expect((await newRequest).postDataJSON()).toEqual({
      question: "8103 这周会到多少动物？",
      history: [],
      pageSize: 10,
    });
    await expect(answer).toHaveCount(3);
    await expect(answer.last()).toContainText(/8103.*已核实\s*1\s*笼/);
    await expect(chat.getByRole("button", { name: "新话题" })).toHaveAttribute("aria-pressed", "false");
    await chat.getByRole("button", { name: "反馈此回答" }).last().click();
    const feedback = page.getByRole("dialog", { name: "提交反馈" });
    await expect(feedback.getByText("查询编号", { exact: false })).toBeVisible();
    await expect(feedback.getByRole("textbox", { name: "问题描述" })).toHaveValue("");
  } finally {
    await page.request.delete(`/api/intake-batches/${batchId}`);
    await page.request.delete(`/api/rooms/${roomId}`);
  }
});
