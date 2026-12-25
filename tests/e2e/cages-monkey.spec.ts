import { expect, selectAntOptionByKeyboard, test } from "./fixtures";

test.afterEach(async ({ page }) => {
  const response = await page.request.get("/api/bootstrap?scope=room&roomId=room-e2e-monkey");
  if (response.ok()) {
    const data = (await response.json()) as { occupancies?: Array<{ id: string }> };
    for (const occupancy of data.occupancies || []) {
      await page.request.delete(`/api/occupancies/${occupancy.id}`);
    }
  }
  await page.request.delete("/api/rooms/room-e2e-monkey");
});

test("monkey rooms preserve sex, birth date, and calculated age", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);

  await page.request.post("/api/rooms", {
    data: {
      item: {
        id: "room-e2e-monkey",
        name: "E2E 猴房",
        area: "E2E",
        facility: "island",
        defaultSpecies: "monkey",
        defaultBillingItem: "monkey",
        defaultCustomerType: "internal",
        defaultAnimalCount: 1,
      },
    },
  });
  await page.request.post("/api/racks", {
    data: {
      item: { id: "rack-e2e-monkey-1", roomId: "room-e2e-monkey", name: "猴房 01 号笼架", index: 1, rows: 1, cols: 2 },
    },
  });
  await page.request.post("/api/cage-slots", {
    data: { item: { id: "slot-e2e-monkey-a01", rackId: "rack-e2e-monkey-1", row: 1, col: 1, status: "empty" } },
  });
  await page.request.post("/api/cage-slots", {
    data: { item: { id: "slot-e2e-monkey-a02", rackId: "rack-e2e-monkey-1", row: 1, col: 2, status: "empty" } },
  });
  // Seed the second slot before opening the workspace so the batch edit
  // also verifies that different individual birth dates are preserved.
  const secondBirthDate = "2024-02-17";
  const created = await page.request.post("/api/occupancies", {
    data: {
      item: {
        id: "occupancy-e2e-monkey-second",
        slotId: "slot-e2e-monkey-a02",
        cageCode: "E2E 猴房-01-B1",
        status: "active",
        species: "monkey",
        animalSex: "female",
        birthDate: secondBirthDate,
        startDate: "2025-01-01",
      },
    },
  });
  await expect(created).toBeOK();
  await page.goto("/app");

  await page.getByRole("menuitem", { name: /笼位管理/ }).click();
  await page.locator("#cages-room-select").click();
  await page.locator(".ant-select-dropdown").filter({ visible: true }).getByText("E2E 猴房", { exact: true }).click();
  await expect(
    page.locator("#cages-room-select").locator("xpath=ancestor::div[contains(@class, 'ant-select')][1]"),
  ).toContainText("E2E 猴房");
  const rack = page
    .getByRole("region", { name: "房间笼架布局", exact: true })
    .getByRole("button", { name: /^猴房 01 号笼架/ });
  await rack.click();
  await page.getByRole("button", { name: /E2E 猴房-01-A1/ }).click();
  const details = page.getByRole("group", { name: "猴个体信息", exact: true });
  const birth = details.getByLabel("出生日期", { exact: true });
  const age = details.getByLabel("年龄", { exact: true });
  const birthDate = "2024-01-15";
  async function enterBirthDate() {
    await birth.fill(birthDate);
    await birth.press("Tab");
    await expect(age).not.toHaveValue("自动计算");
  }
  await expect(details).toBeVisible();
  await selectAntOptionByKeyboard(page, details.getByRole("combobox", { name: "性别", exact: true }), 2);
  await enterBirthDate();
  let restoreBirthDate = false;
  for (const [width, height] of [
    [1440, 900],
    [1180, 900],
    [760, 900],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    const mobile = width < 768;
    const controlHeight = mobile ? 40 : 32;
    if (!mobile && restoreBirthDate) {
      await expect(details.getByRole("textbox", { name: "出生日期", exact: true })).toBeVisible();
      await enterBirthDate();
      restoreBirthDate = false;
    }
    await expect(page.getByRole("dialog")).toHaveCSS("transform", "none");
    await expect(page.getByRole("button", { name: "保存笼位", exact: true })).toBeInViewport({ ratio: 1 });
    const ageField = mobile ? details.locator('[data-ui="mobile-field"]:has(#monkey-age)') : age;
    await expect(ageField).toHaveCSS("height", `${controlHeight}px`);
    await expect(age).toHaveAttribute("readonly", "");
    await expect(age).toHaveCSS("font-size", mobile ? "16px" : "14px");
    await expect(
      mobile ? details.getByRole("button", { name: "性别", exact: true }) : details.locator(".ant-select"),
    ).toHaveCSS("height", mobile ? "44px" : "32px");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const geometry = await details.evaluate((root, isMobile) => {
      const form = root.closest("form")!;
      const save = form.closest(".modal-shell")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      const birth = root.querySelector('[aria-label="出生日期"]')!;
      const picker = isMobile ? birth : birth.closest(".ant-picker")!;
      const sexInput = root.querySelector("#cage-slot-sex")!;
      const sex = isMobile ? sexInput : sexInput.closest(".ant-select")!;
      const ageInput = root.querySelector("#monkey-age")!;
      const age = isMobile ? ageInput.closest('[data-ui="mobile-field"]')! : ageInput;
      const clear = isMobile
        ? root.querySelector('[aria-label="清除出生日期"]')!
        : picker.querySelector(".ant-picker-clear")!;
      const row = root.querySelector(".compact-form-row")!;
      const controls = [sex, picker, age].map((element) => ({
        height: element.getBoundingClientRect().height,
        top: element.getBoundingClientRect().top,
        minHeight: getComputedStyle(element).minHeight,
        radius: getComputedStyle(element).borderRadius,
      }));
      const rules: { selector: string; css: string }[] = [];
      const collect = (items: CSSRuleList) => {
        for (const rule of items) {
          if (
            rule instanceof CSSStyleRule &&
            /compact-slot-form|compact-form-row|cage-slot-modal button/.test(rule.selectorText)
          ) {
            rules.push({ selector: rule.selectorText, css: rule.style.cssText });
          } else if (rule instanceof CSSGroupingRule) collect(rule.cssRules);
        }
      };
      for (const sheet of document.styleSheets) collect(sheet.cssRules);
      return {
        controls,
        editor: {
          submittedBySave: save.form === form,
          scroll: getComputedStyle(form).overflowY,
          bottom: form.getBoundingClientRect().bottom,
          actionTop: save.getBoundingClientRect().top,
        },
        inputHeight: birth.getBoundingClientRect().height,
        clear: {
          height: clear.getBoundingClientRect().height,
          width: clear.getBoundingClientRect().width,
          minHeight: getComputedStyle(clear).minHeight,
        },
        row: {
          display: getComputedStyle(row).display,
          alignItems: getComputedStyle(row).alignItems,
        },
        pageOverflow: document.documentElement.scrollWidth > innerWidth,
        rules,
      };
    }, mobile);
    await testInfo.attach(`cage-editor-${width}-geometry`, {
      body: JSON.stringify(geometry),
      contentType: "application/json",
    });
    await page.screenshot({ path: testInfo.outputPath(`cage-editor-${width}.png`), animations: "disabled" });
    expect(geometry.controls.map((control) => control.height)).toEqual(mobile ? [44, 44, 40] : [32, 32, 32]);
    expect(geometry.clear.height).toBe(geometry.clear.width);
    expect(geometry.pageOverflow).toBe(false);
    expect(geometry.editor.submittedBySave).toBe(true);
    expect(geometry.editor.scroll).toBe("auto");
    expect(geometry.editor.bottom).toBeLessThanOrEqual(geometry.editor.actionTop);
    if (mobile) {
      expect(geometry.clear.height).toBe(44);
      await expect(details.getByRole("button", { name: "性别", exact: true })).toHaveText("雌");
      await expect(birth).toHaveText(birthDate);
      await details.getByRole("button", { name: "清除出生日期", exact: true }).click();
      await expect(birth).toHaveText("请选择日期");
      await expect(birth).toBeFocused();
      await expect(age).toHaveValue("自动计算");
      restoreBirthDate = true;
      continue;
    }

    expect(geometry.clear.height).toBeLessThan(32);
    expect(new Set(geometry.controls.map((control) => control.top)).size).toBe(1);
    await birth.focus();
    await birth.press("Tab");
    const clear = details.getByRole("button", { name: "清除", exact: true });
    await expect(clear).toBeFocused();
    await expect(clear).not.toHaveCSS("outline-style", "none");
    await clear.press("Enter");
    await expect(birth).toHaveValue("");
    await expect(age).toHaveValue("自动计算");
    await enterBirthDate();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "保存笼位", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存" })).toContainText("已保存");

  const response = await page.request.get("/api/bootstrap?scope=room&roomId=room-e2e-monkey");
  const data = (await response.json()) as { occupancies: Array<{ animalSex?: string; birthDate?: string }> };
  expect(data.occupancies).toEqual(
    expect.arrayContaining([expect.objectContaining({ animalSex: "female", birthDate: "2024-01-15" })]),
  );
  const full = await (await page.request.get("/api/infrastructure/rooms/room-e2e-monkey")).json();
  const original = full.occupancies.find((item: { slotId: string }) => item.slotId === "slot-e2e-monkey-a01");
  expect(original.updatedAt).toContain("T");
  expect(original).toMatchObject({ animalSex: "female", birthDate });
  await expect(page.getByRole("button", { name: /E2E 猴房-01-B1/ })).toContainText("雌");
  const beforeBatch = await (await page.request.get("/api/infrastructure/rooms/room-e2e-monkey?view=cages")).json();
  const versions = new Map(
    beforeBatch.occupancies.map((item: { id: string; updatedAt: string }) => [item.id, item.updatedAt]),
  );
  const calls: Array<{
    method: string;
    path: string;
    payload: { item: { id: string }; expectedUpdatedAt: string } | null;
  }> = [];
  page.on("request", (request) => {
    const address = new URL(request.url());
    if (
      address.pathname === "/api/infrastructure/rooms/room-e2e-monkey" ||
      address.pathname.startsWith("/api/occupancies/")
    )
      calls.push({
        method: request.method(),
        path: address.pathname + address.search,
        payload: request.method() === "PUT" ? request.postDataJSON() : null,
      });
  });
  const toolbar = page.getByRole("group", { name: "笼位图操作", exact: true });
  await toolbar.getByRole("button", { name: "多选录入", exact: true }).click();
  const selectAll = toolbar.getByRole("button", { name: "全选当前", exact: true });
  await expect(selectAll).toBeDisabled();
  await rack.click();
  await selectAll.click();
  await toolbar.getByRole("button", { name: "批量编辑", exact: true }).click();
  const batch = page.getByRole("dialog", { name: "批量编辑 2 个笼位", exact: true });
  await expect(batch.getByRole("button", { name: "批量保存", exact: true })).toBeInViewport({ ratio: 1 });
  await batch.getByLabel("备注", { exact: true }).fill("E2E 批量版本验证");
  await batch.getByRole("button", { name: "批量保存", exact: true }).click();
  await expect(batch).toBeHidden();
  const writes = calls.filter((call) => call.method === "PUT");
  expect(writes).toHaveLength(2);
  for (const call of writes) expect(call.payload?.expectedUpdatedAt).toBe(versions.get(call.payload!.item.id));
  expect(calls.filter((call) => call.method === "GET").map((call) => call.path)).toEqual([
    "/api/infrastructure/rooms/room-e2e-monkey?view=cages",
  ]);
  const afterBatch = await (await page.request.get("/api/infrastructure/rooms/room-e2e-monkey?view=cages")).json();
  expect(afterBatch.occupancies).toHaveLength(2);
  for (const item of afterBatch.occupancies) {
    expect(item.notes).toBe("E2E 批量版本验证");
    expect(item.animalSex).toBe("female");
    expect(item.birthDate).toBe(item.id === original.id ? birthDate : secondBirthDate);
    expect(item.updatedAt).not.toBe(versions.get(item.id));
  }
});
