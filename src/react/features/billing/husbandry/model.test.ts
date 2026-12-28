import { describe, expect, it } from "vitest";
import { count, previousMonth, roomChoices, selectFacilities, shareLabel } from "./model";

describe("月度在养笼数", () => {
  it("按北京时间取上个完整自然月，不受月末和跨年的影响", () => {
    expect(previousMonth(new Date("2026-12-31T15:59:59Z"))).toBe("2026-11");
    expect(previousMonth(new Date("2026-12-31T16:00:00Z"))).toBe("2026-12");
    expect(previousMonth(new Date("2024-03-31T12:00:00Z"))).toBe("2024-02");
  });
  it("按设施收窄同名房间，保留仍可选的房间，清空筛选表示全部", () => {
    const rooms = [
      { id: "a", name: "101", facility: "zhujiang", facilityName: "珠江新城" },
      { id: "b", name: "101", facility: "bioisland", facilityName: "生物岛" },
      { id: "c", name: "102", facility: "zhujiang", facilityName: "珠江新城" },
    ];
    const filters = { period: "2026-11", facilities: [], roomIds: ["a", "b"] };
    expect(roomChoices(rooms, [])).toEqual(rooms);
    expect(roomChoices(rooms, ["zhujiang"])).toEqual([rooms[0], rooms[2]]);
    expect(selectFacilities(filters, ["bioisland"], rooms).roomIds).toEqual(["b"]);
    expect(selectFacilities(filters, ["zhujiang", "bioisland"], rooms).roomIds).toEqual(["a", "b"]);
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
