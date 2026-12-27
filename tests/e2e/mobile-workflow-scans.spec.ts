import { execFileSync } from "node:child_process";
import { devices, type Locator } from "@playwright/test";
import { seedTestInfrastructure, expect, openWorkflowCenter, quantityPaperPhoto, test } from "./fixtures";

test.use({ hasTouch: true, userAgent: devices["iPhone 13"].userAgent });

test("单据跟踪手机通过单一入口上传照片或 PDF，支持追加、调序和合并", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  await expect(login).toBeOK();
  await seedTestInfrastructure(page.request);
  await page.goto("/app");
  const month = new Date().toISOString().slice(0, 7);
  const pi = "手机扫描件测试";
  const sheet = await page.request.post("/api/quantity-sheets", {
    data: {
      sheet: {
        id: "camera-sheet",
        month,
        pi,
        iacuc: "E2E-CAMERA",
        roomId: "room-e2e-8014",
        roomName: "8014",
        manager: "系统管理员",
        project: "手机扫描件测试项目",
        owner: "E2E 实验负责人",
        funding: "E2E-FUND-CAMERA",
        billingUnit: "cage_day",
        animalDetailEnabled: false,
        initialCageCount: 15,
        rows: [{ date: month + "-01", cageCount: 15 }],
      },
    },
  });
  await expect(sheet).toBeOK();
  const issued = await page.request.post("/api/billing-statements/generate-by-pi", {
    data: { pi, month, sourceType: "quantity_sheet", persist: true, initiate: true },
  });
  await expect(issued).toBeOK();
  const { id, totalAmount } = (await issued.json()).workflow;
  expect(totalAmount).toBeGreaterThan(0);
  const path = `/api/billing-workflows/${id}/attachments`;
  const uploads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === path) uploads.push(url.searchParams.get("kind") || "");
  });

  const button = (target: Locator, name: string) => target.getByRole("button", { name, exact: true });
  async function pick(target: Locator, name: string) {
    await expect(target.locator('input[type="file"]')).toHaveCount(1);
    if (name !== "添加下一页") {
      await expect(target.getByRole("button")).toHaveCount(1);
      await expect(button(target, name)).toHaveText("上传扫描件");
    }
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 15000 }),
      button(target, name).click({ timeout: 12000 }),
    ]);
    expect(await chooser.element().getAttribute("capture")).toBeNull();
    expect(chooser.isMultiple()).toBe(true);
    const accept = await chooser.element().getAttribute("accept");
    if (name === "添加下一页") {
      expect(accept).toBe("image/*");
    } else {
      expect(accept).toContain("application/pdf");
      expect(accept).toContain("image/jpeg");
    }
    return chooser;
  }

  await openWorkflowCenter(page);
  const row = page.locator('[data-ui="mobile-record-list"] article').filter({ hasText: pi });
  await button(row, "登记").click();
  const form = page.getByRole("dialog", { name: /交回登记/ });
  await form.getByRole("switch", { name: "饲养费结算单" }).click();
  const scan = form.getByRole("group", { name: "饲养费结算单扫描件" });
  const review = page.getByRole("dialog", { name: "确认上传 · 饲养费结算单扫描件" });
  const portrait = quantityPaperPhoto("page.png");
  const landscape = {
    name: "page.jpg",
    mimeType: "image/jpeg",
    buffer: execFileSync(process.execPath, [
      "scripts/run_python.mjs",
      "-c",
      "import sys; from PIL import Image; Image.new('RGB', (80, 40), 'white').save(sys.stdout.buffer, 'JPEG')",
    ]),
  };
  await (await pick(scan, "上传饲养费结算单扫描件")).setFiles(portrait);
  await expect(review.getByAltText("第 1 页预览")).toBeVisible();
  await (await pick(review, "添加下一页")).setFiles(landscape);
  await expect(review.getByText("第 2 / 2 页")).toBeVisible();
  await button(review, "前移").click();
  await expect(review.getByText("第 1 / 2 页")).toBeVisible();
  await expect(review.getByText("page.jpg")).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(review.getByText("第 1 / 2 页")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(uploads).toEqual([]);
  await button(review, "合并上传（2 页）").click();
  await expect(review).toBeHidden({ timeout: 10000 });
  const name = pi + "课题组-实验动物饲养费核算汇总表-" + month.replace("-", "年") + "月.pdf";
  const link = scan.getByRole("link", { name, exact: true });
  await expect(link).toBeVisible();
  const download = await page.request.get((await link.getAttribute("href"))!);
  await expect(download).toBeOK();
  const order = execFileSync(
    process.execPath,
    [
      "scripts/run_python.mjs",
      "-c",
      "import io,sys; from pypdf import PdfReader; print([p.mediabox.width > p.mediabox.height for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages])",
    ],
    { input: await download.body(), encoding: "utf8" },
  );
  expect(order.trim()).toBe("[True, False]");
  await button(form, "保存登记").click();
  await expect(form).toBeHidden();
  await button(row, "查看").click();
  const detail = page.getByRole("dialog", { name: /结算流程详情/ });
  await expect(button(detail, "补录报销单")).toBeVisible();
  await button(detail, "补录报销单").click();
  const recording = page.getByRole("dialog", { name: /补录报销单/ });
  const receipt = recording.getByRole("group", { name: "报销单扫描件" });
  await (await pick(receipt, "上传报销单扫描件")).setFiles([portrait, landscape]);
  const receiptReview = page.getByRole("dialog", { name: "确认上传 · 报销单扫描件" });
  await expect(receiptReview.getByText("第 1 / 2 页")).toBeVisible();
  await button(receiptReview, "取消").click();
  await expect(receiptReview).toBeHidden();
  expect(uploads).toEqual(["settlement"]);
  await (
    await pick(receipt, "上传报销单扫描件")
  ).setFiles({ name: "报销.pdf", mimeType: "application/pdf", buffer: await download.body() });
  await expect(receiptReview).toBeVisible();
  await expect(button(receiptReview, "添加下一页")).toHaveCount(0);
  await button(receiptReview, "确认上传").click();
  await expect(receiptReview).toBeHidden();
  await expect(receipt.getByRole("link", { name: "报销.pdf" })).toBeVisible();
  expect(uploads).toEqual(["settlement", "reimbursement"]);
  await button(receipt, "删除报销.pdf").click();
  const confirmation = page.getByRole("dialog", { name: "删除这份扫描件？" });
  await button(confirmation, "取消").click();
  await expect(receipt.getByRole("link")).toBeVisible();
  await button(receipt, "删除报销.pdf").click();
  await button(confirmation, "确认删除").click();
  await expect(receipt.getByRole("link")).toHaveCount(0);
  await expect(button(receipt, "上传报销单扫描件")).toBeEnabled();
});
