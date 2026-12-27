import type { Page } from "@playwright/test";
import type { WorkspaceView } from "../../src/react/state/uiTypes";
import { APP_VERSION } from "../../src/react/version";
import { expect, useRealReleaseAnnouncements as restoreAnnouncementRoutes } from "./fixtures";

/** Authenticate each audit's own browser context without repeating the login UI journey. */
export async function authenticateAuditAdmin(page: Page, options?: { realAnnouncements?: boolean }) {
  const response = await page.request.post("/api/auth/login", {
    data: { username: "admin", password: "admin123" },
  });
  await expect(response).toBeOK();
  if (options?.realAnnouncements) await acknowledgeCurrentRelease(page);
}

/** Keep the HTTP cache enabled during startup for sessions that can acknowledge the real notice. */
export async function acknowledgeCurrentRelease(page: Page) {
  await restoreAnnouncementRoutes(page);
  await expect(await page.request.post(`/api/release-announcements/${APP_VERSION}/acknowledge`)).toBeOK();
}

/** Exercise the normal workspace restore path with only a view preference.
 * Data, identity and permissions still come from this test's own server session. */
export async function openAuditWorkspace(page: Page, initialView?: WorkspaceView) {
  if (initialView) {
    await page.addInitScript((activeView) => {
      if (window.top === window && location.pathname === "/app" && !localStorage.getItem("cageledger.ui.v2")) {
        localStorage.setItem("cageledger.ui.v2", JSON.stringify({ activeView }));
      }
    }, initialView);
  }
  await page.goto("/app");
  await expect(page.getByLabel("用户名", { exact: true })).toBeHidden();
}

export async function openAuthenticatedAuditPage(
  page: Page,
  options?: { realAnnouncements?: boolean; initialView?: WorkspaceView },
) {
  await authenticateAuditAdmin(page, options);
  await openAuditWorkspace(page, options?.initialView);
}
