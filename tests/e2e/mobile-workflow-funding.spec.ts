import { devices, type Locator } from "@playwright/test";
import { expect, openWorkflowCenter, test } from "./fixtures";

test.use({ hasTouch: true, userAgent: devices["iPhone 13"].userAgent, viewport: { width: 390, height: 844 } });

async function expectReachable(control: Locator) {
  await expect
    .poll(() =>
      control.evaluate((node) => {
        const viewport = window.visualViewport!;
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return (
          box.top >= viewport.offsetTop &&
          box.bottom <= viewport.offsetTop + viewport.height &&
          box.left >= 0 &&
          box.right <= viewport.width &&
          node.contains(hit)
        );
      }),
    )
    .toBe(true);
}

test("手机交回登记先选经费本，搜索时键盘上方仍可点选或手填", async ({ page }, info) => {
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  await expect(login).toBeOK();
  const workflow = {
    id: "workflow-funding",
    month: "2026-11",
    pi: "经费本测试",
    totalAmount: 100,
    iacucs: ["Z2026001"],
    workflowStatus: "statement_sent",
    reimbursementFormReturned: false,
  };
  const options = Array.from({ length: 20 }, (_, index) => ({
    value: `FUND-${100 + index}`,
    label: `实验项目 ${index + 1}（经费本编号：FUND-${100 + index}）`,
    source: "fundCode",
    iacucs: workflow.iacucs,
  }));
  await page.route("**/api/billing-workflows?*", (route) =>
    route.fulfill({ json: { items: [workflow], page: { limit: 10, offset: 0, total: 1 } } }),
  );
  await page.route(`**/api/billing-workflows/${workflow.id}?view=registration-attachments`, (route) =>
    route.fulfill({ json: { items: [], workflowStatus: workflow.workflowStatus } }),
  );
  await page.route("**/api/billing-workflows/*/funding-options", (route) =>
    route.fulfill({
      json: { items: options, piFundingBookOptions: options, piFundingBookNos: options.map(({ value }) => value) },
    }),
  );
  await page.goto("/app");
  await openWorkflowCenter(page);
  const row = page.locator('[data-ui="mobile-record-list"] article').filter({ hasText: workflow.pi });
  await row.getByRole("button", { name: "登记", exact: true }).tap();
  const form = page.getByRole("dialog", { name: /交回登记/ });
  await form.getByRole("switch", { name: "饲养费结算单" }).tap();
  await form.getByRole("switch", { name: "报销单", exact: true }).tap();
  const fields = form.getByRole("button", { name: "经费本编号", exact: true });
  await fields.first().tap();
  const panel = page.getByRole("dialog", { name: "经费本编号", exact: true });
  const input = panel.getByLabel("搜索或输入经费本编号");
  await expect(input).toBeVisible();
  await expect(input).toHaveCSS("font-size", "16px");
  await expect(input).not.toBeFocused();
  await expectReachable(panel.getByText(options[0].label));
  await input.tap();
  await expect(input).toBeFocused();

  // iOS shrinks and pans the visual viewport while retaining the layout viewport.
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { configurable: true, value: 340 },
      offsetTop: { configurable: true, value: 55 },
    });
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  });
  await expectReachable(input);
  await expectReachable(panel.getByText(options[0].label));
  await input.fill("fund-119");
  const choice = panel.getByText(options[19].label);
  await expect(panel.getByText(options[0].label)).toHaveCount(0);
  await expectReachable(input);
  await expectReachable(choice);
  await info.attach("手机键盘上方的经费本选项", {
    body: await page.screenshot({ clip: { x: 0, y: 55, width: 390, height: 340 } }),
    contentType: "image/png",
  });
  await choice.tap();
  await expect(panel).toBeHidden();
  await expect(fields.first()).toHaveText("FUND-119");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await form.getByRole("button", { name: "添加报销单号" }).tap();
  await fields.nth(1).tap();
  await input.fill("CUSTOM-2");
  const manual = panel.getByRole("button", { name: "填入编号" });
  await expectReachable(manual);
  expect(
    await manual.evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button.querySelector("span") ?? button);
      return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
    }),
  ).toBe(1);
  await manual.tap();
  await expect(fields).toHaveText(["FUND-119", "CUSTOM-2"]);
});
