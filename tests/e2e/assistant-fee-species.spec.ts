import { expect, test } from "./fixtures";

test("mobile fee conversation narrows the same person's month by species and amount", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } }),
  ).toBeOK();
  const month = "2026-10";
  const person = "费测甲";
  const question = `${person}教授10月份饲养费多少？`;
  const rooms: string[] = [];
  const sheets: string[] = [];
  let workflowId: string | undefined;
  try {
    for (const species of ["monkey", "rabbit"]) {
      const room = `assistant-fee-room-${species}`;
      const id = `assistant-fee-sheet-${species}`;
      const roomName = species === "monkey" ? "费用验收猴房" : "费用验收兔房";
      await expect(
        await page.request.post("/api/rooms", {
          data: {
            item: {
              id: room,
              name: roomName,
              area: "E2E",
              roomManager: "系统管理员",
              facility: "zhujiang",
              defaultSpecies: species,
              defaultBillingItem: species,
              defaultCustomerType: "internal",
              defaultAnimalCount: 1,
            },
          },
        }),
      ).toBeOK();
      rooms.push(room);
      await expect(
        await page.request.post("/api/quantity-sheets", {
          data: {
            sheet: {
              id,
              month,
              roomId: room,
              roomName,
              pi: person,
              iacuc: `E2E-FEE-${species.toUpperCase()}`,
              manager: "系统管理员",
              owner: "示例实验员",
              project: "物种费用验收",
              billingUnit: "animal_day",
              animalDetailEnabled: true,
              pageCount: 1,
              rows: [{ id: "last-day", date: "2026-10-31", animalCount: 1, cageCount: 1 }],
            },
          },
        }),
      ).toBeOK();
      sheets.push(id);
    }
    const live = await page.request.post("/api/assistant/ask", {
      data: { question: "猴子呢", context: { kind: "feeding_fee", person, months: [month] } },
    });
    await expect(live).toBeOK();
    expect((await live.json()).summary.groups[0].rows[0]).toMatchObject({ source: "live", grossAmount: 35 });
    const issued = await page.request.post("/api/billing-statements/generate-by-pi", {
      data: { pi: person, month, sourceType: "quantity_sheet", persist: true, initiate: true },
    });
    await expect(issued).toBeOK();
    workflowId = (await issued.json()).workflow.id;
    // Supply the first turn's interpreted scope. Every displayed amount comes from the authorized fee endpoint.
    await page.route(
      "**/api/assistant/ask",
      async (route) => {
        expect(route.request().postDataJSON().question).toBe(question);
        const response = await page.request.post("/api/assistant/ask", {
          data: {
            question: "10月份呢",
            context: { kind: "feeding_fee", person, months: [month] },
            dialogue: { question },
          },
        });
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.goto("/app");
    await page.getByRole("button", { name: "打开 CageLedger 助手" }).click();
    const drawer = page.getByRole("dialog", { name: "CageLedger 助手" });
    const send = async (text: string) => {
      await drawer.getByRole("textbox", { name: "业务查询问题" }).fill(text);
      await drawer.getByRole("button", { name: "查询", exact: true }).click();
    };
    const headline = drawer.getByLabel("本次查询金额").last();
    await send(question);
    await expect(headline).toContainText("40.00");
    await expect(drawer.getByText(/来自账单快照/)).toBeVisible();
    await send("猴子呢");
    await expect(drawer.getByRole("heading", { name: `${person}的饲养费 · 猴` })).toBeVisible();
    await expect(headline).toContainText("35.00");
    await drawer.screenshot({ path: testInfo.outputPath("fee-species-followup.png"), animations: "disabled" });
    await send("应缴呢？");
    await expect(headline).toContainText("应缴饲养费");
    await expect(headline).toContainText("35.00");
    await send("那兔子的呢？");
    await expect(drawer.getByRole("heading", { name: `${person}的饲养费 · 兔` })).toBeVisible();
    await expect(headline).toHaveText(/应缴饲养费[^\d]*5\.00/);
    await send("全部物种呢");
    await expect(headline).toContainText("应缴饲养费");
    await expect(headline).toContainText("40.00");
  } finally {
    if (workflowId) await page.request.delete(`/api/billing-workflows/${workflowId}`);
    for (const id of sheets) await page.request.delete(`/api/quantity-sheets/${id}`);
    for (const room of rooms) await page.request.delete(`/api/rooms/${room}`);
  }
});
