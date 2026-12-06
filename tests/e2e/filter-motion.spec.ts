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
        await openAuthenticatedAuditPage(page);
        for (const [group, label, filter] of [
          ["笼卡管理", "待接收批次", "批次号"],
          ["饲养费管理", "已保存数量统计表", "IACUC"],
          ["结算管理", "结算列表", "项目负责人姓名"],
          ["结算管理", "单据跟踪", "状态"],
        ]) {
          await openNavigationEntry(page, group, label);
          const trigger = page.getByRole("button", { name: `筛选${filter}`, exact: true });
          await trigger.click();
          const input = page.getByPlaceholder("搜索当前列");
          await expect(input).toBeInViewport();
          await input.fill("检查筛选");
          await expect(input).toHaveValue("检查筛选");
          const panel = page.locator(".ant-popover").filter({ has: input });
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
          await page.getByRole("button", { name: "完成", exact: true }).click();
          await expect(input).toBeHidden();
          await trigger.focus();
          await page.keyboard.press("Enter");
          await expect(input).toBeInViewport();
          await expect(input).toHaveValue("");
          await page.getByRole("button", { name: "完成", exact: true }).click();
          await expect(input).toBeHidden();
        }
      },
    );
  }
}
