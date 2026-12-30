import { memo, type CSSProperties } from "react";
import { cageDisplayStatus, cageOccupancyPeople, cageSpecies, slotPosition } from "../../../../domain/cages";
import { speciesLabel } from "../../../../domain/intake";
import type { CageSlot, Occupancy } from "../../../api/contracts";
import { cageProjectKey } from "./roomProjectColors";

export interface RoomRackPreviewData {
  slots: readonly CageSlot[];
  occupancyBySlot: ReadonlyMap<string, Occupancy>;
  occupancyStrains?: Readonly<Record<string, string>>;
  roomSpecies: string;
  projectColors: ReadonlyMap<string, string>;
  today: string;
}

// Selection and movement update the rack frame without changing its slot contents.
export const RoomRackPreview = memo(function RoomRackPreview({
  slots,
  occupancyBySlot,
  occupancyStrains,
  roomSpecies,
  projectColors,
  today,
  showSummary,
  position,
}: RoomRackPreviewData & {
  showSummary: boolean;
  position: (slot: CageSlot) => { column: number; row: number };
}) {
  return slots.map((slot) => {
    const occupancy = occupancyBySlot.get(slot.id) ?? null;
    const iacuc = cageProjectKey(occupancy?.iacuc);
    const people = showSummary && occupancy && cageOccupancyPeople(occupancy);
    const storedStrain = occupancy && occupancyStrains?.[occupancy.id];
    const strain = typeof storedStrain === "string" ? storedStrain : "";
    const animal = showSummary && occupancy && (strain || speciesLabel(cageSpecies(occupancy.species, roomSpecies)));
    const count = occupancy?.animalCount;
    const { column, row } = position(slot);
    return (
      <span
        className="cage-room-slot"
        key={slot.id}
        data-cage-status={cageDisplayStatus(slot, occupancy, today)}
        style={
          {
            gridArea: `${row} / ${column}`,
            "--cage-project-fill": projectColors.get(iacuc),
          } as CSSProperties
        }
      >
        {showSummary ? (
          <span className="cage-room-slot-summary">
            <strong className="cage-room-slot-header">{slotPosition(slot)}</strong>
            {iacuc || (people && people.names) ? (
              <span className="cage-room-slot-record">
                {iacuc ? (
                  <strong className="cage-room-slot-iacuc" title={iacuc}>
                    {iacuc}
                  </strong>
                ) : null}
                {people && people.names ? (
                  <span className="cage-room-slot-people" title={people.description}>
                    {people.names}
                  </span>
                ) : null}
              </span>
            ) : null}
            {animal || count != null ? (
              <span className="cage-room-slot-animals">
                {animal ? (
                  <span className="cage-room-slot-animal" title={`${strain ? "动物品系" : "动物种类"} ${animal}`}>
                    {animal}
                  </span>
                ) : null}
                {count != null ? (
                  <span className="cage-room-slot-count" title={`${count} 只`}>
                    {count} 只
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    );
  });
});
