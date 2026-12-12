import { writeFile } from "node:fs/promises";
import type { Locator, Page, TestInfo } from "@playwright/test";
import type { PlacementWriteResponse, RoomWorkspace } from "../../src/contracts/infrastructure";
import { captureUiAudit, contrastFromLayers } from "./uiAudit";
import {
  chooseCageRoom,
  ensureTestInfrastructure,
  expect,
  openIntakeEntry,
  openNavigationEntry,
  test,
} from "./fixtures";

const slotLabels =
  ".slot-code, .slot-iacuc, .slot-person, .slot-state, .slot-animal-type, .slot-animal-count, .slot-animal-meta";

test.afterEach(async ({ page }) => {
  await page.request.delete(`/api/intake-batches/toolbar-intake-${page.viewportSize()!.width}`);
  await page.request.delete("/api/racks/rack-e2e-toolbar-2");
});

async function captureToolbar(page: Page, testInfo: TestInfo, name: string, toolbar: Locator) {
  await toolbar.scrollIntoViewIfNeeded();
  const localButton = toolbar.locator("button:enabled").first();
  const button = (await localButton.count()) ? localButton : page.getByRole("button", { name: "本页操作" });
  await button.focus();
  await expect(button).toBeFocused();
  await button.hover();
  const height = page.viewportSize()!.height;
  await expect(toolbar).toHaveCSS("position", height > 500 ? "sticky" : "relative");
  const evidence = await toolbar.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      rect: element.getBoundingClientRect().toJSON(),
      viewport: { width: innerWidth, height: innerHeight },
      overflow: document.documentElement.scrollWidth > innerWidth,
      display: style.display,
      gridTemplateColumns: style.gridTemplateColumns,
      gap: style.gap,
      minWidth: style.minWidth,
      overflowX: style.overflowX,
      position: style.position,
      zIndex: style.zIndex,
      buttons: [...element.querySelectorAll("button")].map((item) => ({
        label: item.textContent,
        rect: item.getBoundingClientRect().toJSON(),
        disabled: item.disabled,
        inActions: Boolean(item.closest(".app-command-bar-actions")),
      })),
    };
  });
  expect(evidence.overflow).toBe(false);
  expect(evidence.rect.right).toBeLessThanOrEqual(evidence.viewport.width + 1);
  for (const item of evidence.buttons) {
    if (item.label === "清空选择") expect(item.inActions).toBe(true);
    expect(item.rect.right).toBeLessThanOrEqual(evidence.viewport.width + 1);
    expect(item.rect.height).toBe(evidence.viewport.width < 768 ? 44 : 32);
  }
  const evidencePath = testInfo.outputPath(`${name}-computed-style.json`);
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
  await testInfo.attach(`${name}-computed-style`, { path: evidencePath, contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
}

async function inspectSlotContrast(page: Page, testInfo: TestInfo, name: string) {
  const slot = page.getByRole("button", { name: /8014-01-A1/ });
  const samples = await slot.evaluate(
    (root, selector) =>
      [...root.querySelectorAll<HTMLElement>(selector)]
        .filter((element) => element.getClientRects().length && element.textContent?.trim())
        .map((element) => {
          const layers = [];
          for (let current: HTMLElement | null = element; current; current = current.parentElement) {
            const style = getComputedStyle(current);
            layers.push({ color: style.color, background: style.backgroundColor, opacity: style.opacity });
          }
          return { text: element.textContent, layers };
        }),
    slotLabels,
  );
  expect(samples.length).toBeGreaterThan(0);
  const bounds = await slot.evaluate((root, selector) => {
    const cell = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => element.getClientRects().length)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return { text: element.textContent, withinCell: rect.left >= cell.left && rect.right <= cell.right };
      });
  }, slotLabels);
  for (const label of bounds) expect(label.withinCell, `${name}: ${label.text}`).toBe(true);
  const evidence = samples.map((sample) => ({ text: sample.text, contrast: contrastFromLayers(sample.layers) }));
  for (const sample of evidence) expect(sample.contrast, `${name}: ${sample.text}`).toBeGreaterThanOrEqual(4.5);
  await testInfo.attach(name, { body: JSON.stringify(evidence), contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
}

async function expectPageHeadingAlignment(toolbar: Locator) {
  const heading = toolbar.getByRole("heading");
  await expect(heading).toHaveCSS("font-size", "24px");
  await expect(heading).toHaveCSS("font-weight", "600");
  const layout = await heading.evaluate((element) => {
    const bar = element.closest('[data-ui="workspace-toolbar"]')!;
    const workspace = element.closest(".workspace-view")!;
    return {
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
      inset: bar.getBoundingClientRect().left - workspace.getBoundingClientRect().left,
      topInset: bar.getBoundingClientRect().top - workspace.getBoundingClientRect().top,
      insideCard: Boolean(bar.closest(".ant-card")),
    };
  });
  expect(layout.lineHeight).toBeCloseTo(32, 1);
  expect(layout.inset).toBeCloseTo(0, 1);
  expect(layout.topInset).toBeCloseTo(0, 1);
  expect(layout.insideCard).toBe(false);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 390, height: 844 },
  { width: 670, height: 390 },
  { width: 844, height: 390 },
]) {
  test(`intake and cage toolbars keep actions and scoped selection available at ${viewport.width}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/app");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("admin123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("heading", { name: "实验动物笼位管理与计费系统", exact: true })).toBeVisible();
    await ensureTestInfrastructure(page);
    const mobile = viewport.width < 768;
    const pageActions = page.getByRole("button", { name: "本页操作", exact: true });
    const action = async (toolbar: Locator, name: string | RegExp) => {
      if (!mobile) return toolbar.getByRole("button", { name, exact: true });
      if ((await pageActions.getAttribute("aria-expanded")) === "false") await pageActions.click();
      return page.getByRole("menuitem", { name, exact: true });
    };
    const batchId = `toolbar-intake-${viewport.width}`;
    const batchNo = `工具栏验证-${viewport.width}`;
    expect(
      (
        await page.request.post("/api/intake-batches", {
          data: {
            item: {
              id: batchId,
              receiverName: "系统管理员",
              status: "pending_print",
              batchNo,
              iacuc: "Z2026001",
              supplier: "工具栏供应单位",
              pi: "工具栏项目负责人",
              owner: "实验负责人",
              roomName: "8014",
              intakeDate: "2026-09-12",
              endDate: "2026-10-12",
              quantity: 1,
              finalCardCount: 1,
              species: "mouse",
              cards: [],
            },
          },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post("/api/racks", {
          data: {
            item: {
              id: "rack-e2e-toolbar-2",
              roomId: "room-e2e-8014",
              name: "工具栏第二笼架",
              index: 2,
              rows: 1,
              cols: 1,
            },
          },
        })
      ).ok(),
    ).toBe(true);
    await page.reload();
    await openIntakeEntry(page);
    const entry = page.getByRole("group", { name: "笼卡录入操作", exact: true });
    await expect(entry.getByRole("button", { name: "保存待接收批次", exact: true })).toBeEnabled();
    await expectPageHeadingAlignment(entry);
    await captureToolbar(page, testInfo, "intake-entry", entry);
    await page.getByLabel("结束日期", { exact: true }).scrollIntoViewIfNeeded();
    if (viewport.height > 500) await expect(entry).toBeInViewport({ ratio: 1 });
    await entry.getByRole("button", { name: "保存待接收批次", exact: true }).click({ trial: true });

    await openNavigationEntry(page, "笼卡管理", "待接收批次");
    const batchCheckbox = page.getByRole("checkbox", { name: `选择 ${batchNo}`, exact: true });
    if (mobile) await page.locator(".mobile-select-record").filter({ has: batchCheckbox }).click();
    else await batchCheckbox.check();
    await expect(batchCheckbox).toBeChecked();
    const batches = page.getByRole("group", { name: "待接收批次批量操作", exact: true });
    await expectPageHeadingAlignment(batches);
    await captureToolbar(page, testInfo, "intake-selection", batches);
    await (await action(batches, "清空选择")).click();
    await expect(batches.getByText(/^已选 \d+ 项/)).toHaveCount(0);
    await expect(batches).toHaveCSS("position", "relative");

    expect((await page.request.post("/api/intake-batches/mark-printed", { data: { ids: [batchId] } })).ok()).toBe(true);
    expect(
      (
        await page.request.post(`/api/intake-batches/${batchId}/confirm-receipt`, {
          data: { actualReceiptDate: "2026-09-12", cardCount: 1 },
        })
      ).ok(),
    ).toBe(true);
    if (mobile) await page.getByRole("tab", { name: "笼位", exact: true }).click();
    else await page.getByRole("menuitem", { name: /笼位管理/ }).click();
    await chooseCageRoom(page, "8014");
    const cages = page.getByRole("group", { name: "笼位图操作", exact: true });
    const roomMap = page.getByRole("region", { name: "房间笼架布局", exact: true });
    const firstRack = roomMap.getByRole("button", { name: /^8014 01 号笼架/ });
    const secondRack = roomMap.getByRole("button", { name: /^工具栏第二笼架/ });
    const firstSlot = roomMap.getByRole("button", { name: /8014-01-A1/ });
    const zoom = page.getByRole("button", { name: "恢复房间图比例", exact: true });
    const exitFullscreen = page.getByRole("button", { name: "退出全屏", exact: true });
    const cageMenu = page.getByRole("menu", { name: "笼位图操作", exact: true });
    const cagePrimary = async (name: string) =>
      mobile ? action(cages, name) : cages.getByRole("button", { name, exact: true });
    const resetZoom = async () => {
      if (mobile) {
        await roomMap.press("Escape");
        await expect(page.getByRole("button", { name: "缩小房间图", exact: true })).toBeDisabled();
      } else await zoom.click();
    };
    if (mobile) {
      if (viewport.width === 390) {
        await page.emulateMedia({ colorScheme: "dark" });
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      }
      await expect(pageActions).toHaveCount(1);
      await expect(cages.getByRole("button")).toHaveCount(0);
      await expect(pageActions).toHaveCSS("position", "fixed");
      await expect(pageActions).toHaveText("");
      const left = (await pageActions.boundingBox())!;
      const right = (await page.getByRole("button", { name: "打开 CageLedger 助手" }).boundingBox())!;
      const nav = (await page.locator('[data-ui="mobile-navigation"]').boundingBox())!;
      expect(Math.min(left.width, left.height)).toBeGreaterThanOrEqual(44);
      expect(left.x).toBeLessThanOrEqual(24);
      expect(left.x + left.width).toBeLessThan(right.x);
      expect(left.y).toBeCloseTo(right.y, 0);
      expect(left.y + left.height).toBeLessThan(nav.y);
      if (viewport.width === 390) await page.screenshot({ path: testInfo.outputPath("cages-actions-dark.png") });
      await pageActions.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: "笼位图操作", exact: true });
      await expect(menu.getByRole("menuitem", { name: /待进驻/ })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name: "多选录入", exact: true })).toBeFocused();
      if (viewport.width === 390) {
        await page.screenshot({ path: testInfo.outputPath("cages-menu-dark.png"), animations: "disabled" });
      }
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(pageActions).toBeFocused();
    } else {
      await expect(pageActions).toHaveCount(0);
    }
    await (await action(cages, "多选录入")).click();
    await expect(await action(cages, "全选当前")).toBeDisabled();
    if (mobile) await page.keyboard.press("Escape");
    await expect(firstSlot).toBeHidden();
    await firstRack.click();
    await (await action(cages, "全选当前")).click();
    if (mobile) {
      await exitFullscreen.click();
      await expect(zoom).toHaveText("300%");
    }
    await expect(cages).toContainText("已选 2 项");
    await captureToolbar(page, testInfo, "cages-selection", cages);
    if (mobile) await page.getByRole("button", { name: "全屏查看笼位图", exact: true }).click();
    if (viewport.width === 390) await page.setViewportSize({ width: 844, height: 390 });
    const batchEdit = await cagePrimary("批量编辑");
    if (mobile) {
      await expect(cageMenu).toContainText("已选 2 项");
      await expect(pageActions).toHaveText("");
    }
    await batchEdit.click();
    await expect(page.getByRole("dialog", { name: "批量编辑 2 个笼位", exact: true })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
    if (viewport.width === 390) await page.setViewportSize(viewport);
    await expect(roomMap.getByRole("button", { name: /个空位$/ })).toHaveCount(2);
    await resetZoom();
    await secondRack.click();
    await expect(secondRack).toHaveAttribute("aria-pressed", "true");
    await expect(await cagePrimary("批量编辑")).toBeDisabled();
    await expect((mobile ? cageMenu : cages).getByText(/^已选 \d+ 项/)).toHaveCount(0);
    if (mobile) await page.keyboard.press("Escape");
    await resetZoom();
    await (await action(cages, /待进驻/)).click();
    await page
      .getByRole("dialog", { name: "待进驻动物", exact: true })
      .getByRole("button", { name: "选择空笼位", exact: true })
      .click();
    await expect(await cagePrimary("确认预留")).toBeDisabled();
    await expect(await action(cages, "取消预留")).toBeEnabled();
    await expect(mobile ? cageMenu : cages).not.toContainText("正在处理");
    if (mobile) await page.keyboard.press("Escape");
    await expect(firstSlot).toBeHidden();
    await firstRack.click();
    await page.getByRole("button", { name: /8014-01-A1/ }).click();
    const confirm = await cagePrimary("确认预留");
    await expect(confirm).toBeEnabled();
    if (mobile) {
      await expect(exitFullscreen).toBeVisible();
      await expect(cageMenu).toContainText(`${batchNo} · 预留到 8014-01-A1`);
      await confirm.evaluate((item) => item.scrollIntoView({ block: "center", behavior: "instant" }));
      await expect(confirm).toBeInViewport({ ratio: 1 });
      await confirm.click({ trial: true });
      await page.screenshot({ path: testInfo.outputPath("cages-reservation.png"), animations: "disabled" });
    } else await captureToolbar(page, testInfo, "cages-reservation", cages);
    await (await action(cages, "清空选择")).click();
    if (mobile) await pageActions.click();
    await expect(
      (mobile ? cageMenu : cages).getByRole(mobile ? "menuitem" : "button", { name: "确认预留", exact: true }),
    ).toHaveCount(0);
    if (viewport.width === 1440) {
      const room = async () => {
        const response = await page.request.get("/api/infrastructure/rooms/room-e2e-8014?view=cages");
        expect(response.ok()).toBe(true);
        return (await response.json()) as RoomWorkspace;
      };
      let occupancyId = "";
      try {
        await cages.getByRole("button", { name: /待进驻/ }).click();
        const placement = page.getByRole("dialog", { name: "待进驻动物", exact: true });
        await placement.getByRole("button", { name: "选择空笼位", exact: true }).click();
        await page.getByRole("button", { name: /8014-01-A1/ }).click();
        await cages.getByRole("button", { name: "确认预留", exact: true }).click();
        await expect(page.getByRole("status").filter({ hasText: "笼位已预留" })).toBeVisible();
        const reserved = (await room()).placementTasks.find((task) => task.sourceBatchId === batchId)!;
        expect(reserved.status).toBe("reserved");
        occupancyId = reserved.reservedOccupancyId!;
        expect(occupancyId).toBeTruthy();
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme });
          await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
          await inspectSlotContrast(page, testInfo, `reserved-slot-${colorScheme}`);
        }
        await page.emulateMedia({ colorScheme: "light" });
        await cages.getByRole("button", { name: /待进驻/ }).click();
        let attempts = 0;
        let releaseMoveIn!: () => void;
        const moveInGate = new Promise<void>((resolve) => {
          releaseMoveIn = resolve;
        });
        await page.route(`**/api/placement-tasks/${reserved.id}/move-in`, async (route) => {
          attempts += 1;
          if (attempts > 1) return route.fallback();
          await moveInGate;
          await route.fulfill({ status: 503, json: { error: "测试入驻失败，请重试" } });
        });
        // Ant loading icons contribute a prefix to the button's accessible name.
        const moveIn = placement.getByRole("button", { name: /正式入驻$/ });
        try {
          await moveIn.click();
          await expect(moveIn).toBeDisabled();
          await expect(moveIn).toHaveClass(/ant-btn-loading/);
        } finally {
          releaseMoveIn();
        }
        await expect(placement.getByRole("alert")).toContainText("测试入驻失败，请重试");
        await expect(moveIn).toBeEnabled();
        const failed = await room();
        expect(failed.placementTasks.find((task) => task.id === reserved.id)?.status).toBe("reserved");
        expect(failed.occupancies.find((item) => item.id === occupancyId)?.status).toBe("reserved");
        expect(attempts).toBe(1);
        const labelColors = await placement.getByText("已预留", { exact: true }).evaluate((element) => ({
          text: getComputedStyle(element).color,
          background: getComputedStyle(element).backgroundColor,
        }));
        expect(labelColors.text).not.toBe(labelColors.background);
        await page.screenshot({ path: testInfo.outputPath("placement-error.png"), animations: "disabled" });
        await captureUiAudit(page, testInfo, "placement-recovery", placement);
        await page.emulateMedia({ colorScheme: "dark" });
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await expect(placement.getByRole("alert")).toContainText("测试入驻失败，请重试");
        const darkLabelColors = await placement.getByText("已预留", { exact: true }).evaluate((element) => ({
          text: getComputedStyle(element).color,
          background: getComputedStyle(element).backgroundColor,
        }));
        expect(darkLabelColors.text).not.toBe(darkLabelColors.background);
        await page.screenshot({ path: testInfo.outputPath("placement-recovery-dark.png"), animations: "disabled" });
        await page.emulateMedia({ colorScheme: "light" });
        expect(attempts).toBe(1);
        const confirmedMoveIn = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/api/placement-tasks/${reserved.id}/move-in`,
        );
        await moveIn.click();
        const confirmed = (await (await confirmedMoveIn).json()) as PlacementWriteResponse;
        expect(confirmed.task).toMatchObject({ id: reserved.id, status: "active" });
        expect(confirmed.occupancy).toMatchObject({ id: occupancyId, status: "active" });
        // The cage-room view intentionally omits completed placement tasks.
        await expect
          .poll(async () => {
            const current = await room();
            return [
              current.placementTasks.some((task) => task.id === reserved.id),
              current.occupancies.find((item) => item.id === occupancyId)?.status,
            ];
          })
          .toEqual([false, "active"]);
        expect(attempts).toBe(2);
        await expect(placement.getByRole("alert")).toHaveCount(0);
        await placement.getByRole("button", { name: "关闭", exact: true }).click();
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme });
          await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
          await inspectSlotContrast(page, testInfo, `active-slot-${colorScheme}`);
        }
        for (const [tone, endDate] of [
          ["active", "2099-01-01"],
          ["overdue", "2000-02-01"],
        ]) {
          const item = (await room()).occupancies.find((entry) => entry.id === occupancyId)!;
          expect(item.status).toBe("active");
          const updated = await page.request.put(`/api/occupancies/${occupancyId}`, {
            data: { item: { ...item, startDate: "2000-01-01", endDate }, expectedUpdatedAt: item.updatedAt },
          });
          expect(updated.ok()).toBe(true);
          await page.reload();
          await chooseCageRoom(page, "8014");
          await firstRack.click();
          const slot = page.getByRole("button", { name: /8014-01-A1/ });
          await expect(slot).toHaveAttribute("data-cage-status", tone);
          for (const colorScheme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme });
            await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
            await inspectSlotContrast(page, testInfo, `${tone}-slot-${colorScheme}`);
          }
        }
      } finally {
        if (occupancyId) await page.request.delete(`/api/occupancies/${occupancyId}`);
      }
    }
    await page.request.delete(`/api/intake-batches/${batchId}`);
  });
}
