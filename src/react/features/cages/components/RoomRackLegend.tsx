import { Flex } from "antd";
import { cageStatusLabels } from "../../../../domain/cages";

export function RoomRackLegend() {
  return (
    <Flex gap={12} wrap>
      {Object.entries(cageStatusLabels).map(([status, label]) => (
        <span className="cage-map-key" key={status}>
          <i data-cage-status={status} aria-hidden="true" />
          {label}
        </span>
      ))}
    </Flex>
  );
}
