import type { OccupancyWriteResponse, RoomWorkspace } from "../../src/contracts/infrastructure";
import { chooseCageRoom, expect, test } from "./fixtures";

test("cage moves confirm one saved occupancy from the map or the mobile editor", async ({ page }) => {
  const roomId = "e2e-occupancy-move-room";
  const roomName = "验证移动笼位房间";
  const rackId = "e2e-occupancy-move-rack";
  const fromSlotId = "e2e-occupancy-move-b1";
  const toSlotId = "e2e-occupancy-move-c2";
  const occupancyId = "e2e-occupancy-move-record";
  const movePath = `/api/occupancies/${occupancyId}/move`;
  const roomPath = `/api/infrastructure/rooms/${roomId}?view=cages`;
  const occupancy = {
    id: occupancyId,
    slotId: fromSlotId,
    cageCode: `${roomName}-01-B1`,
    status: "active",
    iacuc: "Z2099001",
    project: "移动验证项目",
    pi: "项目负责人甲",
    owner: "实验负责人乙",
    animalCount: 5,
    species: "mouse",
    strainStandard: "ICR",
    startDate: "2026-01-01",
    endDate: "2099-01-01",
    notes: "保存时的业务内容",
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const login = await page.request.post("/api/auth/login", { data: { username: "admin", password: "admin123" } });
  expect(login.ok()).toBe(true);

  async function create(entity: string, item: object) {
    const response = await page.request.post(`/api/${entity}`, { data: { item } });
    expect(response.ok(), await response.text()).toBe(true);
  }

  async function workspace() {
    const response = await page.request.get(roomPath);
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as RoomWorkspace;
  }

  try {
    await create("rooms", { id: roomId, name: roomName, defaultSpecies: "mouse" });
    await create("racks", { id: rackId, roomId, name: "移动验证笼架", index: 1, rows: 2, cols: 3 });
    await create("cage-slots", { id: fromSlotId, rackId, row: 1, col: 2, status: "empty" });
    await create("cage-slots", { id: toSlotId, rackId, row: 2, col: 3, status: "empty" });
    await create("occupancies", occupancy);
    const initial = await workspace();
    const saved = initial.occupancies[0];
    const writes: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === movePath) {
        writes.push(request.postDataJSON());
      }
    });

    await page.goto("/app");
    await page.getByRole("menuitem", { name: /笼位管理/ }).click();
    await chooseCageRoom(page, roomName);
    const map = page.getByRole("region", { name: "房间笼架布局" });
    await map.getByRole("button", { name: /^移动验证笼架/ }).click();
    const b1 = map.getByRole("button", { name: new RegExp(`${roomName}-01-B1`) });
    const c2 = map.getByRole("button", { name: new RegExp(`${roomName}-01-C2`) });
    const dialog = page.getByRole("dialog", { name: "移动笼位", exact: true });
    await expect(b1).toHaveAttribute("draggable", "true");
    await expect(c2).toHaveAttribute("data-cage-status", "empty");

    await b1.dragTo(c2);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "确认移动", exact: true })).toBeEnabled();
    expect(writes).toEqual([]);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(b1).toBeFocused();
    expect(writes).toEqual([]);
    expect(await workspace()).toEqual(initial);

    await b1.dragTo(c2);
    await expect(dialog).toBeVisible();
    expect(writes).toEqual([]);
    const desktopWrite = page.waitForResponse((response) => new URL(response.url()).pathname === movePath);
    await dialog.getByRole("button", { name: "确认移动", exact: true }).click();
    const desktopResponse = await desktopWrite;
    expect(desktopResponse.ok(), await desktopResponse.text()).toBe(true);
    const moved = (await desktopResponse.json()) as OccupancyWriteResponse;
    expect(writes).toEqual([{ fromSlotId, toSlotId, expectedUpdatedAt: saved.updatedAt }]);
    await expect(dialog).toBeHidden();
    await expect(b1).toBeFocused();
    await expect(b1).toHaveAttribute("data-cage-status", "empty");
    await expect(c2).toHaveAttribute("data-cage-status", "active");
    await expect(c2).toContainText("5 只");
    const after = await workspace();
    expect(after.slots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fromSlotId, status: "empty" }),
        expect.objectContaining({ id: toSlotId, status: "active" }),
      ]),
    );
    expect(after.occupancies).toMatchObject([
      { ...occupancy, slotId: toSlotId, cageCode: `${roomName}-01-C2`, updatedAt: moved.item.updatedAt },
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await c2.press("Enter");
    const editor = page.getByRole("dialog", { name: `编辑笼位 ${roomName}-01-C2`, exact: true });
    await editor.getByRole("button", { name: "移动笼位", exact: true }).press("Enter");
    await expect(editor).toBeHidden();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "目标笼位", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "目标笼位", exact: true });
    await expect(picker.getByText(`${roomName}-01-B1`, { exact: true }).first()).toBeVisible();
    await picker.getByRole("button", { name: "确定", exact: true }).click();
    await expect(picker).toBeHidden();
    expect(writes).toHaveLength(1);

    const mobileWrite = page.waitForResponse((response) => new URL(response.url()).pathname === movePath);
    await dialog.getByRole("button", { name: "确认移动", exact: true }).press("Enter");
    const mobileResponse = await mobileWrite;
    expect(mobileResponse.ok(), await mobileResponse.text()).toBe(true);
    await expect(dialog).toBeHidden();
    await expect(c2).toBeFocused();
    await expect(b1).toHaveAttribute("data-cage-status", "active");
    await expect(c2).toHaveAttribute("data-cage-status", "empty");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ fromSlotId: toSlotId, toSlotId: fromSlotId, expectedUpdatedAt: moved.item.updatedAt });
    expect((await workspace()).occupancies).toMatchObject([occupancy]);
  } finally {
    await page.request.delete(`/api/occupancies/${occupancyId}`);
    await page.request.delete(`/api/rooms/${roomId}`);
  }
});
