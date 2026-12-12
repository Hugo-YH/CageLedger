import type { CageRoom } from "../../api/contracts";

export const facilityLabels: Record<string, string> = { zhujiang: "珠江新城设施", bioisland: "生物岛设施" };

export function roomFacility(room: CageRoom) {
  const facility = room.facility?.trim() || "zhujiang";
  return facility === "island" ? "bioisland" : facility;
}
