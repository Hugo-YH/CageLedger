import { openAuthenticatedAuditPage } from "./auditSession";
import { compatibilityCase } from "./compatibilityCases";
import { expect, openNavigationEntry, test } from "./fixtures";

const viewports = [
  { width: 1440, height: 900 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 844, height: 390 },
];

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  for (const viewport of viewports) {
    test(
      `column filters stay onscreen: ${reducedMotion} ${viewport.width}`,
      compatibilityCase(`filter-motion-${reducedMotion}-${viewport.width}`, viewport.width >= 1180),
      async ({ page }, testInfo) => {
        test.setTimeout(60_000);
        await page.setViewportSize(viewport);
        await page.emulateMedia({ reducedMotion });
        await openAuthenticatedAuditPage(page, { realAnnouncements: true, initialView: "intake-batches" });
        const mobile = viewport.width < 768;
        for (const [group, label, filter] of [
          ["", "待接收批次", "批次编号"],
          ["饲养费管理", "已保存数量统计表", "IACUC"],
          ["结算管理", "结算列表", "项目负责人姓名"],
          ["结算管理", "单据跟踪", "状态"],
        ]) {
          if (group) await openNavigationEntry(page, group, label);
          const trigger = page.getByRole("button", { name: `筛选${filter}`, exact: true });
          await trigger.click();
          const input = page.getByLabel(`搜索${filter}筛选选项`, { exact: true });
          await expect(input).toBeInViewport();
          await input.fill("检查筛选");
          await expect(input).toHaveValue("检查筛选");
          const panel = mobile
            ? page.getByRole("dialog", { name: `筛选${filter}`, exact: true })
            : page.locator(".ant-popover").filter({ has: input });
          const done = panel.getByRole("button", { name: mobile ? "应用" : "完成", exact: true });
          await testInfo.attach(`${label}-geometry`, {
            body: JSON.stringify(
              await panel.evaluate((element) => {
                const style = getComputedStyle(element);
                return {
                  rect: element.getBoundingClientRect().toJSON(),
                  position: style.position,
                  display: style.display,
                  zIndex: style.zIndex,
                  transitionProperty: style.transitionProperty,
                  transitionDuration: style.transitionDuration,
                  scrollWidth: element.scrollWidth,
                  clientWidth: element.clientWidth,
                };
              }),
            ),
            contentType: "application/json",
          });
          await testInfo.attach(`${label}-open`, { body: await page.screenshot(), contentType: "image/png" });
          await done.click();
          await expect(input).toBeHidden();
          await trigger.focus();
          await page.keyboard.press("Enter");
          await expect(input).toBeInViewport();
          await expect(input).toHaveValue("");
          await done.press("Enter");
          await expect(input).toBeHidden();
        }
      },
    );
  }
}
