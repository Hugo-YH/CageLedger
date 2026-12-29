import { describe, expect, it } from "vitest";
import {
  cageChange,
  changeLabel,
  movementTotal,
  count,
  dailyRows,
  groupRooms,
  previousMonth,
  principalRooms,
  roomChoices,
  selectFacilities,
  shareLabel,
} from "./model";

describe("月度在养笼数", () => {
  it("按北京时间取上个完整自然月，不受月末和跨年的影响", () => {
    expect(previousMonth(new Date("2026-12-31T15:59:59Z"))).toBe("2026-11");
    expect(previousMonth(new Date("2026-12-31T16:00:00Z"))).toBe("2026-12");
    expect(previousMonth(new Date("2024-03-31T12:00:00Z"))).toBe("2024-02");
  });
  it("按设施收窄同名房间，保留仍可选的房间，清空筛选表示全部", () => {
    const rooms = [
      { id: "a", name: "101", facility: "zhujiang", facilityName: "珠江新城", area: "保种区" },
      { id: "b", name: "101", facility: "bioisland", facilityName: "生物岛", area: "" },
      { id: "c", name: "102", facility: "zhujiang", facilityName: "珠江新城", area: "实验区" },
    ];
    const filters = { period: "2026-11", facilities: [], roomIds: ["a", "b"] };
    expect(roomChoices(rooms, [])).toEqual(rooms);
    expect(roomChoices(rooms, ["zhujiang"])).toEqual([rooms[0], rooms[2]]);
    expect(selectFacilities(filters, ["bioisland"], rooms).roomIds).toEqual(["b"]);
    expect(selectFacilities(filters, ["zhujiang", "bioisland"], rooms).roomIds).toEqual(["a", "b"]);
  });
  it("按区域聚合同一伦理的房间，保留同名房间和缺失区域，不用房号推断", () => {
    const room = { facility: "zhujiang", facilityName: "珠江新城", cageDays: 1, closing: 1, share: 0.2, name: "8105" };
    const rooms = [
      { ...room, id: "x", area: " 实验区 ", name: "8103" },
      { ...room, id: "a", area: "保种区" },
      { ...room, id: "b", area: "保种", name: "8104" },
      { ...room, id: "c", facility: "bioisland", facilityName: "生物岛", area: "实验区" },
      { ...room, id: "d", area: "" },
    ];
    expect(groupRooms(rooms)).toEqual([
      ["保种区", [rooms[1], rooms[2]]],
      ["实验区", [rooms[0]]],
      ["生物岛", [rooms[3]]],
      ["区域待核对", [rooms[4]]],
    ]);
  });
  it("按负责人合并不同伦理的同一饲养间，保留同名房间、零和未知的区别", () => {
    const room = (id: string, closing: number | null) => ({
      id,
      closing,
      name: "8105",
      area: "保种区",
      facility: "zhujiang",
      facilityName: "珠江新城",
      opening: null,
      average: null,
      cageDays: null,
      share: null,
    });
    const protocols = [
      { rooms: [room("a", 2), room("b", null), room("c", null), room("d", null)] },
      { rooms: [room("a", 4), room("b", 0), room("c", null), room("d", 1)] },
      { rooms: [room("a", null)] },
    ];
    expect(principalRooms(protocols).map(({ id, closing }) => [id, closing])).toEqual([
      ["a", 6],
      ["d", 1],
      ["b", 0],
      ["c", null],
    ]);
    expect(protocols[0].rooms.map(({ closing }) => closing)).toEqual([2, null, null, null]);
  });
  it("区分未填、明确为零、很小的份额和完整占比", () => {
    expect(count(null)).toBe("—");
    expect(count(0)).toBe("0");
    expect(count(450 / 30)).toBe("15");
    expect([null, 0, 0.0001, 0.5, 0.9999, 1].map(shareLabel)).toEqual([
      "—",
      "0.0%",
      "<0.1%",
      "50.0%",
      ">99.9%",
      "100.0%",
    ]);
  });
  it("日均在养四舍五入显示整笼", () => {
    expect(count(3514 / 31)).toBe("113");
    expect(count(450 / 31)).toBe("15");
    expect(count(0.5)).toBe("1");
    expect(count(0.49)).toBe("0");
  });
});

describe("动物增减与月度用笼变化", () => {
  it("伦理明细逐日对齐笼数和只数，保留缺报、清零和同日双向变化", () => {
    expect(
      dailyRows({
        days: [null, 0, 4],
        animals: { days: [null, 0, 12], recordedDays: 2, partialDays: 0, opening: null, average: 6, closing: 12 },
        added: [null, 0, 16],
        removed: [null, 0, 4],
      }),
    ).toEqual([
      { day: 1, cages: null, animals: null, added: null, removed: null },
      { day: 2, cages: 0, animals: 0, added: 0, removed: 0 },
      { day: 3, cages: 4, animals: 12, added: 16, removed: 4 },
    ]);
  });
  it("分开合计新增和减少，缺报留空，明确的零可参与合计", () => {
    expect(movementTotal([6, null, 2])).toBe(8);
    expect(movementTotal([4, 1, null])).toBe(5);
    expect(movementTotal([null, 0])).toBe(0);
    expect(movementTotal([null, null])).toBeNull();
  });
  it("只比较完整的期初和期末，期初为零不显示增长率", () => {
    const closing = { closing: 6, closingComplete: true };
    expect(cageChange({ ...closing, opening: 4 })).toEqual({ difference: 2, rate: 0.5 });
    expect(cageChange({ ...closing, opening: 0 })).toEqual({ difference: 6, rate: null });
    expect(cageChange({ ...closing, opening: null })).toEqual({ difference: null, rate: null });
    expect(cageChange({ ...closing, opening: 4, closingComplete: false })).toEqual({ difference: null, rate: null });
    expect(cageChange({ opening: 10, closing: 0, closingComplete: true })).toEqual({ difference: -10, rate: -1 });
    expect(changeLabel(-1, true)).toBe("−100.0%");
    expect(changeLabel(1.5, true)).toBe("+150.0%");
    expect(changeLabel(0, true)).toBe("0.0%");
    expect(changeLabel(null)).toBe("—");
  });
});
