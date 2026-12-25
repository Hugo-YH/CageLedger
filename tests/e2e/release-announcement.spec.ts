import { expect, test, useRealReleaseAnnouncements } from "./fixtures";
import { SYSTEM_RELEASE_NOTES } from "../../src/react/releaseNotes";
import type { Page, Route } from "@playwright/test";
import { unreadReleaseNotes } from "../../src/react/features/shell/releaseAnnouncementModel";
import { APP_VERSION } from "../../src/react/version";

const CURRENT_RELEASE_NOTE = SYSTEM_RELEASE_NOTES.find((note) => note.version === APP_VERSION)!;

test.beforeEach(async ({ page }) => {
  await useRealReleaseAnnouncements(page);
});

test("ignores a previous account's delayed announcement response after switching accounts", async ({ page }) => {
  const suffix = Date.now();
  const previous = `release-old-${suffix}`;
  const current = `release-read-${suffix}`;
  await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  for (const username of [previous, current]) {
    const response = await page.request.post("/api/users", {
      data: { username, password: "release-note-password", displayName: username, role: "room_admin", roomIds: [] },
    });
    expect(response.ok()).toBe(true);
  }
  await page.request.post("/api/auth/logout");
  await page.request.post("/api/auth/login", { data: { username: current, password: "release-note-password" } });
  await page.request.post(`/api/release-announcements/${APP_VERSION}/acknowledge`);
  await page.request.post("/api/auth/logout");

  let finishOld!: () => void;
  let reportOld!: () => void;
  let reportFinished!: () => void;
  const oldRequest = new Promise<void>((resolve) => {
    reportOld = resolve;
  });
  const releaseOld = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  const oldFinished = new Promise<void>((resolve) => {
    reportFinished = resolve;
  });
  await page.route("**/api/release-announcements", async (route) => {
    reportOld();
    await releaseOld;
    await route.fulfill({ json: { acknowledgedVersions: [] } }).catch(() => {});
    reportFinished();
  });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill(previous);
  await page.getByLabel("密码", { exact: true }).fill("release-note-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await oldRequest;
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await page.getByLabel("用户名", { exact: true }).fill(current);
  await page.getByLabel("密码", { exact: true }).fill("release-note-password");
  await page.unroute("**/api/release-announcements");
  const currentStatus = page.waitForResponse((response) => response.url().endsWith("/api/release-announcements"));
  await page.getByRole("button", { name: "登录", exact: true }).click();
  expect((await currentStatus).ok()).toBe(true);
  finishOld();
  await oldFinished;
  await expect(page.getByRole("dialog", { name: "系统更新" })).toBeHidden();
});

test("shows each release once for the signed-in account and supports keyboard dismissal", async ({
  page,
  browser,
}, testInfo) => {
  const username = `release-note-${Date.now()}`;

  await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  await page.request.post("/api/users", {
    data: {
      username,
      password: "release-note-password",
      displayName: "更新说明测试账号",
      role: "room_admin",
      roomIds: [],
    },
  });
  await page.request.post("/api/auth/logout");

  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill("release-note-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "系统更新", exact: true });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(`${CURRENT_RELEASE_NOTE.version} · ${CURRENT_RELEASE_NOTE.title}`, { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toBeFocused();

  for (const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "compact", width: 1180, height: 820 },
    { name: "mobile", width: 760, height: 900 },
    { name: "landscape", width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
    if (viewport.name === "landscape") {
      const body = dialog.locator(".ant-modal-body");
      const bodyMetrics = await body.evaluate((element) => ({
        overflowY: getComputedStyle(element).overflowY,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      }));
      expect(bodyMetrics.overflowY).toBe("auto");
      if (bodyMetrics.scrollHeight > bodyMetrics.clientHeight) {
        await body.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      }
      await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toBeVisible();
    }
    await testInfo.attach(`release-announcement-${viewport.name}`, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  }

  const acknowledgement = page.waitForResponse(
    (response) => response.url().endsWith("/api/release-announcements/acknowledge") && response.ok(),
  );
  await page.keyboard.press("Escape");
  await acknowledgement;
  await expect(dialog).toBeHidden();

  const historyRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/release-announcements") historyRequests.push(request.url());
  });
  // The fresh context can load its sign-in form while the original session
  // restores. Sign in only after checking the first account's persisted receipt.
  const otherContext = await browser.newContext();
  try {
    const otherPage = await otherContext.newPage();
    const [restored] = await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/auth/me?include=workspace&includeAnnouncements=1"),
      ),
      page.reload(),
      otherPage.goto(new URL("/app", page.url()).toString()),
    ]);
    expect((await restored.json()).releaseAnnouncements).toEqual({ acknowledgedVersions: [APP_VERSION] });
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(historyRequests).toEqual([]);
    const status = await page.request.get("/api/release-announcements");
    expect(await status.json()).toEqual({ acknowledgedVersions: [APP_VERSION] });

    await otherPage.getByLabel("用户名", { exact: true }).fill(username);
    await otherPage.getByLabel("密码", { exact: true }).fill("release-note-password");
    const loaded = otherPage.waitForResponse((response) => response.url().endsWith("/api/release-announcements"));
    await otherPage.getByRole("button", { name: "登录", exact: true }).click();
    expect(await (await loaded).json()).toEqual({ acknowledgedVersions: [APP_VERSION] });
    await expect(otherPage.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await expect(otherPage.getByRole("dialog", { name: "系统更新", exact: true })).toBeHidden();
  } finally {
    await otherContext.close();
  }
});

async function loginWithBaseline(page: Page, baseline: string) {
  const username = `missed-release-${Date.now()}`;
  await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  const created = await page.request.post("/api/users", {
    data: { username, password: "release-note-password", displayName: "补看更新账号", role: "room_admin", roomIds: [] },
  });
  expect(created.ok()).toBe(true);
  await page.request.post("/api/auth/logout");
  await page.request.post("/api/auth/login", { data: { username, password: "release-note-password" } });
  // Seed the old endpoint to verify existing per-version records are still recognized.
  const acknowledged = await page.request.post(`/api/release-announcements/${baseline}/acknowledge`);
  expect(acknowledged.ok()).toBe(true);
  await page.goto("/app");
  await expect(page.getByRole("dialog", { name: "系统更新", exact: true })).toBeVisible();
}

test("mobile release panels toggle by keyboard and touch before acknowledging", async ({ page }, info) => {
  const previous = SYSTEM_RELEASE_NOTES.find((note) => note.version !== APP_VERSION)!;
  await page.setViewportSize({ width: 390, height: 844 });
  await loginWithBaseline(page, previous.version);
  const dialog = page.getByRole("dialog", { name: "系统更新", exact: true });
  const heading = dialog.getByRole("button", { name: `${APP_VERSION} · ${CURRENT_RELEASE_NOTE.title}` });
  await expect(dialog.locator(".adm-collapse")).toBeVisible();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await heading.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByText(CURRENT_RELEASE_NOTE.items[0], { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("release-expanded-390.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "我知道了", exact: true }).click();
  await expect(dialog).toBeHidden();
  const history = await (await page.request.get("/api/release-announcements")).json();
  expect(history.acknowledgedVersions).toContain(APP_VERSION);
});

test("missed releases share one dialog and only become acknowledged after a successful retry", async ({
  page,
}, testInfo) => {
  const baseline = SYSTEM_RELEASE_NOTES[3].version;
  const notes = unreadReleaseNotes(SYSTEM_RELEASE_NOTES, APP_VERSION, [baseline]);
  expect(notes.length).toBeGreaterThan(1);
  await loginWithBaseline(page, baseline);
  const dialog = page.getByRole("dialog", { name: "系统更新", exact: true });
  await expect(dialog.locator(".ant-collapse-header")).toHaveText(
    notes.map((note) => `${note.version} · ${note.title}`),
  );
  await expect(dialog).not.toContainText("你上次查看");
  await expect(dialog.getByText(notes[0].items[0], { exact: true })).toBeVisible();

  let firstRequest: Route | undefined;
  let attempts = 0;
  await page.route("**/api/release-announcements/acknowledge", (route) => {
    attempts += 1;
    expect(route.request().postDataJSON()).toEqual({ versions: notes.map((note) => note.version) });
    if (attempts === 1) firstRequest = route;
    else return route.continue();
  });
  await dialog.getByRole("button", { name: "我知道了", exact: true }).click();
  await expect.poll(() => attempts).toBe(1);
  await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toHaveAttribute("aria-busy", "true");
  await expect(dialog.getByRole("button", { name: "查看完整更新记录", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  expect(attempts).toBe(1);
  await firstRequest!.fulfill({ status: 503, json: { error: "测试确认失败" } });
  await expect(dialog.getByRole("alert")).toContainText("确认未成功");
  await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toHaveAttribute("aria-busy", "false");
  expect(await (await page.request.get("/api/release-announcements")).json()).toEqual({
    acknowledgedVersions: [baseline],
  });
  await testInfo.attach("missed-releases-retry", { body: await page.screenshot(), contentType: "image/png" });

  await dialog.getByRole("button", { name: "我知道了", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(attempts).toBe(2);
  const saved = await (await page.request.get("/api/release-announcements")).json();
  expect(saved.acknowledgedVersions.sort()).toEqual([baseline, ...notes.map((note) => note.version)].sort());
  await page.reload();
  await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("a long update list exposes every version, supports expansion, and opens the complete history", async ({
  page,
}, testInfo) => {
  // Keep the oldest unread entry a patch when new releases are added to the catalog.
  const baseline = "1.2.13";
  const notes = unreadReleaseNotes(SYSTEM_RELEASE_NOTES, APP_VERSION, [baseline]);
  expect(notes.length).toBeGreaterThan(3);
  expect(notes[0].version).toBe("1.2.14");
  await page.setViewportSize({ width: 844, height: 390 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginWithBaseline(page, baseline);
  const dialog = page.getByRole("dialog", { name: "系统更新", exact: true });
  const first = dialog.locator(".ant-collapse-header").first();
  await expect(dialog.locator(".ant-collapse-header")).toHaveText(
    notes.map((note) => `${note.version} · ${note.title}`),
  );
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.locator(".ant-collapse-header").filter({ hasText: "1.3.0 ·" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(dialog.locator(".ant-collapse-header").filter({ hasText: `${APP_VERSION} ·` })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByText(notes[0].items[0], { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "我知道了", exact: true })).toBeInViewport();
  await testInfo.attach("missed-releases-long", { body: await page.screenshot(), contentType: "image/png" });
  await Promise.all([
    page.waitForURL(/\/docs\/releases\//, { waitUntil: "load" }),
    dialog.getByRole("button", { name: "查看完整更新记录", exact: true }).click(),
  ]);
  await expect(page).toHaveURL(/\/docs\/releases\//);
  await expect(page.getByRole("heading", { level: 1, name: /更新日志/ })).toBeVisible();
  const history = await (await page.request.get("/api/release-announcements")).json();
  expect(history.acknowledgedVersions.sort()).toEqual([baseline, ...notes.map((note) => note.version)].sort());
});
