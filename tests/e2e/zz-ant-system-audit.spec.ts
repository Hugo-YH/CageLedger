import { openAuthenticatedAuditPage } from "./auditSession";
import { compatibilityCase } from "./compatibilityCases";
import { captureUiAudit } from "./uiAudit";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

import { expect, openNavigationEntry, openSettingsView, test } from "./fixtures";

const entries = [
  ["", "总览"],
  ["笼卡管理", "预约消息识别"],
  ["笼卡管理", "待接收批次"],
  ["笼卡管理", "二维码扫描"],
  ["接收管理", "接收列表"],
  ["检疫管理", "检疫批次"],
  ["检疫管理", "寄生虫检测"],
  ["检疫管理", "ELISA检测"],
  ["检疫管理", "PCR检测"],
  ["检疫管理", "检疫报告"],
  ["", "笼位管理"],
  ["动物管理", "动物巡检"],
  ["动物管理", "异常处置"],
  ["动物管理", "巡检记录"],
  ["动物管理", "巡检标准"],
  ["饲养费管理", "录入数量统计表"],
  ["饲养费管理", "已保存数量统计表"],
  ["技术服务费管理", "录入技术服务明细"],
  ["技术服务费管理", "已保存技术服务明细"],
  ["结算管理", "结算列表"],
  ["结算管理", "单据跟踪"],
  ["结算管理", "汇总导出"],
  ["", "帮助与反馈"],
  ["系统设置", "房间管理"],
  ["系统设置", "实验人员目录"],
  ["系统设置", "业务入口设置"],
  ["系统设置", "工作人员管理"],
  ["系统设置", "IACUC 项目信息"],
  ["系统设置", "项目负责人管理"],
  ["系统设置", "历史台账导入"],
  ["系统设置", "AI 助手设置"],
  ["系统设置", "数据核查"],
  ["系统设置", "关于系统"],
  ["系统设置", "操作日志"],
];

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1180, height: 900 },
  { width: 760, height: 900 },
  { width: 844, height: 390 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
]) {
  test(
    `Ant system page inventory ${viewport.width}`,
    compatibilityCase(`page-inventory-${viewport.width}`, viewport.width >= 1180),
    async ({ page }, testInfo) => {
      test.setTimeout(180000);
      page.setDefaultTimeout(10000);
      const pageToolbarMinHeight = viewport.width < 768 ? 56 : 64;
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openAuthenticatedAuditPage(page);
      for (const [group, label] of entries) {
        if (group === "系统设置") {
          await openSettingsView(page, label);
        } else if (viewport.width < 768) {
          if (label === "总览" || label === "笼位管理") {
            await page.getByRole("tab", { name: label === "总览" ? "总览" : "笼位", exact: true }).click();
          } else {
            await page.getByRole("tab", { name: "更多", exact: true }).click();
            await page.locator(".ant-mobile-navigation-sheet .adm-list-item").getByText(label, { exact: true }).click();
            await expect(page.locator(".ant-mobile-navigation-sheet")).toBeHidden();
          }
        } else if (group) {
          await openNavigationEntry(page, group, label);
        } else {
          await page
            .locator(".ant-main-menu")
            .getByRole("menuitem", { name: new RegExp(label) })
            .click();
        }
        await expect(page.locator('[data-ui="page-skeleton"]')).toHaveCount(0);
        await expect(page.locator(".app-command-bar-title-page")).toBeVisible();
        const geometry = await page.evaluate(() => {
          const main = document.querySelector("main.workspace") || document.querySelector("main");
          const controls = [
            ...(main?.querySelectorAll<HTMLElement>(
              '.ant-btn, .ant-select, .ant-picker, .ant-input-affix-wrapper, .ant-input-number, input.ant-input, .adm-button, [data-ui="mobile-field"], [data-ui="mobile-switch"]',
            ) ?? []),
          ]
            .filter((el) => el.getClientRects().length && !el.closest('[aria-hidden="true"]'))
            .map((el) => {
              const rect = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              return {
                label: el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder"),
                className: el.className,
                width: rect.width,
                height: rect.height,
                font: style.fontSize,
                radius: style.borderRadius,
                color: style.color,
                background: style.backgroundColor,
                weight: style.fontWeight,
                x: rect.x,
                y: rect.y,
              };
            });
          const toolbars = [...document.querySelectorAll<HTMLElement>('[data-ui="workspace-toolbar"]')].map((el) => {
            const style = getComputedStyle(el);
            return {
              display: style.display,
              position: style.position,
              gap: style.gap,
              minWidth: style.minWidth,
              zIndex: style.zIndex,
              overflow: style.overflow,
              titleSize: el.dataset.titleSize,
              minHeight: parseFloat(style.minHeight),
              paddingInline: parseFloat(style.paddingInlineStart),
              rect: el.getBoundingClientRect().toJSON(),
            };
          });
          return {
            controls,
            toolbars,
            typography: [
              ...(main?.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6, p, small, .ant-typography-secondary") ??
                []),
            ]
              .filter((el) => el.getClientRects().length)
              .map((el) => {
                const style = getComputedStyle(el);
                return {
                  text: el.textContent?.slice(0, 100),
                  tag: el.tagName,
                  className: el.className,
                  inCommandBar: !!el.closest('[data-ui="workspace-toolbar"]'),
                  supportingCaption:
                    !!el.closest(".system-card-title") && el.classList.contains("ant-typography-secondary"),
                  diagnosticHeading: el.matches(".system-card-title > span > h3"),
                  formSectionHeading: el.matches(".quantity-field-cluster .field-cluster-head > h3"),
                  font: style.fontFamily,
                  size: style.fontSize,
                  lineHeight: style.lineHeight,
                  weight: style.fontWeight,
                };
              }),
            toolbarButtonsMissingIcons: [
              ...(main?.querySelectorAll<HTMLElement>(
                ":is(.app-command-bar-actions, .app-command-bar-context, .mobile-command-context) :is(.ant-btn, .adm-button)",
              ) ?? []),
            ]
              .filter(
                (el) =>
                  el.getClientRects().length &&
                  !el.querySelector(".ant-btn-icon, .mobile-command-icon, .adm-button-loading-wrapper"),
              )
              .map((el) => el.getAttribute("aria-label") || el.textContent),
            selectionLabels: [
              ...document.querySelectorAll<HTMLElement>(
                ".app-command-bar-context .ant-typography, .mobile-command-selected .adm-tag",
              ),
            ]
              .filter((el) => el.textContent?.startsWith("已选"))
              .map((el) => {
                const style = getComputedStyle(el);
                const insets = [
                  style.paddingTop,
                  style.paddingBottom,
                  style.borderTopWidth,
                  style.borderBottomWidth,
                ].reduce((sum, value) => sum + parseFloat(value), 0);
                return {
                  text: el.textContent,
                  height: el.getBoundingClientRect().height - insets,
                  lineHeight: parseFloat(style.lineHeight),
                };
              }),
            separatePageHeaders: [...(main?.querySelectorAll(".adm-nav-bar") ?? [])].filter(
              (node) => !node.closest('[data-ui="workspace-toolbar"]'),
            ).length,
            mobilePageHeaders:
              main?.querySelectorAll(
                '[data-ui="workspace-toolbar"][data-title-size="page"] .adm-nav-bar .app-command-bar-title-page',
              ).length ?? 0,
            pageToolbar: (() => {
              const heading = main?.querySelector<HTMLElement>(".app-command-bar-title-page");
              const toolbar = heading?.closest<HTMLElement>('[data-ui="workspace-toolbar"]');
              if (!toolbar || !main) return null;
              const bounds = main.getBoundingClientRect();
              const style = getComputedStyle(main);
              return {
                nestedInCard: !!toolbar.closest(".ant-card"),
                x: toolbar.getBoundingClientRect().x,
                width: toolbar.getBoundingClientRect().width,
                expectedX: bounds.x + parseFloat(style.paddingLeft),
                expectedWidth: bounds.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
              };
            })(),
            mobileHeaderGap: (() => {
              const shell = document.querySelector('[data-ui="mobile-page"]');
              const header = shell?.querySelector(":scope > .adm-nav-bar");
              const body = shell?.querySelector(".ant-mobile-page-body");
              return header && body ? body.getBoundingClientRect().top - header.getBoundingClientRect().bottom : null;
            })(),
            pageOverflow: document.documentElement.scrollWidth > innerWidth,
            workspaceOverflow: !!main && main.scrollWidth > main.clientWidth + 1,
            viewport: { width: innerWidth, height: innerHeight },
          };
        });
        await testInfo.attach(`${label}-geometry`, { body: JSON.stringify(geometry), contentType: "application/json" });
        await writeFile(testInfo.outputPath(`${label}-computed-style.json`), JSON.stringify(geometry, null, 2));
        await page.screenshot({ path: testInfo.outputPath(`${label}.png`), animations: "disabled" });
        for (const selection of geometry.selectionLabels)
          expect
            .soft(selection.height, `${label} ${selection.text} must stay readable`)
            .toBeLessThanOrEqual(selection.lineHeight + 1);
        expect.soft(geometry.pageOverflow, `${label} page overflow`).toBe(false);
        expect.soft(geometry.workspaceOverflow, `${label} workspace overflow`).toBe(false);
        expect.soft(geometry.toolbarButtonsMissingIcons, `${label} toolbar action icons`).toEqual([]);
        for (const bar of geometry.toolbars) {
          expect
            .soft(bar.minHeight, `${label} ${bar.titleSize ?? "untitled"} toolbar minimum height`)
            .toBe(bar.titleSize === "page" ? pageToolbarMinHeight : 48);
          expect.soft(bar.rect.height, `${label} toolbar accommodates content`).toBeGreaterThanOrEqual(bar.minHeight);
          if (bar.titleSize === "page")
            expect
              .soft(bar.paddingInline, `${label} page toolbar horizontal padding`)
              .toBe(viewport.width < 768 ? 16 : 24);
        }
        expect.soft(geometry.pageToolbar?.nestedInCard, `${label} title bar outside content card`).toBe(false);
        expect
          .soft(geometry.pageToolbar?.x, `${label} title bar left edge`)
          .toBeCloseTo(geometry.pageToolbar?.expectedX ?? 0, 0);
        expect
          .soft(geometry.pageToolbar?.width, `${label} title bar width`)
          .toBeCloseTo(geometry.pageToolbar?.expectedWidth ?? 0, 0);
        const pageTitles = geometry.typography.filter((item) => item.className.includes("app-command-bar-title-page"));
        expect.soft(geometry.separatePageHeaders, `${label} has no separate page title bar`).toBe(0);
        expect
          .soft(geometry.mobilePageHeaders, `${label} mobile navigation title inside toolbar`)
          .toBe(viewport.width < 768 ? 1 : 0);
        expect.soft(pageTitles.length, `${label} has one page title`).toBe(1);
        expect
          .soft(
            pageTitles.every((item) => item.inCommandBar),
            `${label} title shares its action bar`,
          )
          .toBe(true);
        for (const title of pageTitles) {
          expect.soft(title.size, `${label} page heading size`).toBe("24px");
          expect.soft(parseFloat(title.lineHeight), `${label} page heading line height`).toBeCloseTo(32, 1);
        }
        if (viewport.width >= 768 && ["录入数量统计表", "已保存数量统计表", "关于系统"].includes(label)) {
          const title = geometry.typography.find((item) =>
            label === "关于系统" ? item.text === "系统状态" : item.text === label,
          );
          expect.soft(title?.size, `${label} page title size`).toBe("24px");
          expect.soft(parseFloat(title?.lineHeight ?? "0"), `${label} page title line height`).toBeCloseTo(32, 1);
          expect.soft(title?.weight, `${label} page title weight`).toBe("600");
        }
        for (const section of geometry.typography.filter(
          (item) =>
            item.tag === "H4" ||
            item.formSectionHeading ||
            item.diagnosticHeading ||
            item.className.includes("app-command-bar-title-section"),
        )) {
          expect.soft(section.size, `${label} ${section.text} section size`).toBe("16px");
          expect
            .soft(parseFloat(section.lineHeight), `${label} ${section.text} section line height`)
            .toBeCloseTo(24, 1);
        }
        if (label === "关于系统") {
          for (const caption of geometry.typography.filter((item) => item.supportingCaption)) {
            expect.soft(caption.size, `${caption.text} caption size`).toBe("12px");
            expect.soft(parseFloat(caption.lineHeight), `${caption.text} caption line height`).toBeCloseTo(20, 1);
          }
        }
        if (geometry.mobileHeaderGap !== null)
          expect.soft(geometry.mobileHeaderGap, `${label} navigation gap`).toBeLessThanOrEqual(24);
      }
    },
  );
}

test("quarantine detail actions share one toolbar and remain reachable while scrolling", async ({ page }, testInfo) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByLabel("用户名", { exact: true })).toBeHidden();
  const batchId = randomUUID();
  const name = `UI-${batchId}`;
  const batchResponse = await page.request.post("/api/quarantine/batches", {
    data: {
      item: {
        id: batchId,
        name,
        sources: [
          { id: "a", supplier: "江苏集萃", species: "小鼠", pi: "张三", owner: "李四" },
          { id: "b", supplier: "广东药康", species: "小鼠", pi: "李五", owner: "赵六" },
        ],
      },
    },
  });
  expect(batchResponse.ok(), await batchResponse.text()).toBe(true);
  const recordResponse = await page.request.post("/api/quarantine/tests", {
    data: {
      item: {
        id: randomUUID(),
        batchId,
        method: "parasite",
        reportFormVersion: 2,
        reportMaterial: "皮毛、肠内容物",
        reportSpecimenState: "固体",
        samplingDate: "2026-09-02",
        testDate: "2026-09-03",
        samples: ["a", "b"].map((id, index) => ({
          id,
          number: String(index + 1),
          material: "皮毛、肠内容物",
          specimenState: "固体",
          sourceIds: [id],
          poolCount: 1,
          portionCount: 1,
        })),
        projects: ["体外寄生虫", "体内寄生虫"].map((name, index) => ({
          id: `p${index}`,
          name,
          sampleIds: ["a", "b"],
          results: { a: "negative", b: "negative" },
        })),
      },
    },
  });
  expect(recordResponse.ok(), await recordResponse.text()).toBe(true);
  await openNavigationEntry(page, "检疫管理", "寄生虫检测");
  await page.getByRole("searchbox", { name: "搜索检测记录", exact: true }).fill(name);
  await page.getByRole("searchbox", { name: "搜索检测记录", exact: true }).press("Enter");
  await page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "查看检测记录" }).click();
  await page.getByRole("tab", { name: "寄生虫检测 · 2026-09-03 · 草稿", exact: true }).click();
  await expect(page.getByRole("button", { name: "新建寄生虫检测记录", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新建检测记录", exact: true })).toHaveCount(1);
  const retestPanel = page.getByRole("button", { name: /复检与版本关联/ });
  await retestPanel.click();
  await page.getByRole("combobox", { name: "复检供应商" }).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .getByText("江苏集萃", { exact: true })
    .click();
  const actions = page.getByRole("group", { name: "检疫批次详情操作", exact: true });
  await expect(page.getByRole("group", { name: "报告操作", exact: true })).toHaveCount(0);
  for (const label of ["返回列表", "新建检测记录", "编辑检测", "下载PDF草稿", "出具报告"]) {
    await expect(actions.getByRole("button", { name: label, exact: true })).toHaveCount(1);
  }
  for (const [width, height] of [
    [1440, 900],
    [1180, 900],
    [760, 900],
    [844, 390],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await actions.scrollIntoViewIfNeeded();
    await expect(actions).toHaveCSS("position", "relative");
    const metrics = await actions.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const next = el.nextElementSibling!.getBoundingClientRect();
      const controls = [...el.querySelectorAll<HTMLButtonElement>("button.ant-btn, button.adm-button")]
        .filter((b) => b.getClientRects().length)
        .map((b) => {
          const r = b.getBoundingClientRect();
          const c = getComputedStyle(b);
          const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return {
            label: b.textContent,
            height: r.height,
            radius: c.borderRadius,
            font: c.fontSize,
            reachable: target === b || b.contains(target),
            x: r.x,
            right: r.right,
          };
        });
      return {
        gap: next.top - rect.bottom,
        controls,
        viewport: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(metrics.gap).toBeGreaterThanOrEqual(16);
    expect(metrics.overflow).toBe(false);
    expect(metrics.controls.length).toBeGreaterThanOrEqual(5);
    for (const control of metrics.controls) {
      expect(control.height).toBe(width < 768 ? 44 : 32);
      expect(control.radius).toBe("6px");
      expect(control.font).toBe("14px");
      expect(control.reachable, `${width} ${control.label}`).toBe(true);
    }
    await testInfo.attach(`quarantine-actions-${width}`, {
      body: JSON.stringify(metrics),
      contentType: "application/json",
    });
    await page.screenshot({ path: testInfo.outputPath(`quarantine-detail-${width}.png`), animations: "disabled" });
    await expect(retestPanel).toHaveAttribute("aria-expanded", "true");
    const retest = page.getByRole("form", { name: "复检操作", exact: true });
    const retestSupplier = retest.getByRole(width < 768 ? "button" : "combobox", { name: "复检供应商", exact: true });
    await retestSupplier.scrollIntoViewIfNeeded();
    await expect(retestSupplier).toBeVisible();
    const selected = width < 768 ? retestSupplier : retest.getByTitle("江苏集萃", { exact: true });
    await expect(selected).toBeVisible();
    await expect(selected).toHaveText("江苏集萃");
    await expect(retest.getByRole("button", { name: "按供应商新建复检", exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`quarantine-retest-${width}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "编辑检测", exact: true }).click();
  await expect(page.getByLabel("采样日期", { exact: true })).toBeVisible();
  await captureUiAudit(page, testInfo, "parasite-report-editor");
});

test("public login keeps its fields and actions inside all supported viewports", async ({ page }, testInfo) => {
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await captureUiAudit(page, testInfo, "login");
});
