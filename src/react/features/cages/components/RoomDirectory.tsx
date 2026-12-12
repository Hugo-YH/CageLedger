import { Flex, Typography } from "antd";
import type { CageRoom } from "../../../api/contracts";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";

import { facilityLabels, roomFacility } from "../roomFacility";

export function RoomDirectory({ rooms, onChoose }: { rooms: CageRoom[]; onChoose: (id: string) => void }) {
  const grouped = new Map<string, CageRoom[]>();
  for (const room of rooms) {
    const key = roomFacility(room);
    const group = grouped.get(key);
    if (group) group.push(room);
    else grouped.set(key, [room]);
  }
  return (
    <Flex vertical gap={16}>
      <Flex align="center" wrap gap={8}>
        <Typography.Text strong>请选择饲养间查看笼架</Typography.Text>
        <Typography.Text type="secondary">可在上方输入房间名称查找</Typography.Text>
      </Flex>
      {[...grouped].map(([key, items]) => (
        <Flex key={key} vertical gap={8}>
          <Typography.Text type="secondary">
            {facilityLabels[key] || key} · {items.length} 间
          </Typography.Text>
          <div className="cage-room-directory" role="group" aria-label={facilityLabels[key] || key}>
            {items.map((room) => (
              <Button
                key={room.id}
                title={room.name}
                icon={<ActionIcon name="enter" />}
                onClick={() => {
                  document.getElementById("cages-room-select")?.focus();
                  onChoose(room.id);
                }}
              >
                {room.name}
              </Button>
            ))}
          </div>
        </Flex>
      ))}
    </Flex>
  );
}
