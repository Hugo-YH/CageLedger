import {
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  RotateRightOutlined,
} from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Empty, Flex, Tooltip, Typography, theme } from "antd";
import { useMemo, useState } from "react";
import { currentOccupancyIndex } from "../../../../domain/cages";
import { localToday } from "../../../../domain/iacucValidity";
import { arrangeRoomRacks, rackLayoutGridDivisions, rackPlacementFits } from "../../../../domain/rackLayout";
import type { CageRoom, RackPlacement, RoomRackLayout } from "../../../api/contracts";
import { useRoomWorkspace, useSaveRoomRackLayout } from "../../../api/infrastructure";
import { ModalShell, PageSkeleton, PageState } from "../../../components/WorkspaceUi";
import { HelpPopover } from "../../../components/ui";
import { useAsyncFormAction } from "../../../hooks/useAsyncFormAction";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useUnsavedChanges } from "../../../hooks/useUnsavedChanges";
import { RoomRackMap, type RoomRackMapData } from "./RoomRackMap";
import { roomProjectColors } from "./roomProjectColors";

const directions = [
  { label: "左移一格", column: -1, row: 0, Icon: ArrowLeftOutlined },
  { label: "右移一格", column: 1, row: 0, Icon: ArrowRightOutlined },
  { label: "上移一格", column: 0, row: -1, Icon: ArrowUpOutlined },
  { label: "下移一格", column: 0, row: 1, Icon: ArrowDownOutlined },
];

export function RoomRackLayoutEditor({ room, onClose }: { room: CageRoom; onClose: () => void }) {
  const { token } = theme.useToken();
  const query = useRoomWorkspace(room.id, "cages");
  const data = query.data;
  const today = localToday();
  const [baseline, setBaseline] = useState<RoomRackLayout>();
  const [editedPlacements, setEditedPlacements] = useState<RackPlacement[]>();
  const [activeRackId, setActiveRackId] = useState<string>();
  const [placementError, setPlacementError] = useState("");
  const save = useSaveRoomRackLayout(room.id);
  const action = useAsyncFormAction("笼架布局保存失败，请重试");
  const feedback = useOperationFeedback();
  if (data && !baseline) {
    setBaseline({
      placements: arrangeRoomRacks(data.racks, data.rackLayout?.placements ?? []),
      updatedAt: data.rackLayout?.updatedAt ?? "",
    });
  }
  const placements = editedPlacements ?? baseline?.placements ?? [];
  const dirty = Boolean(editedPlacements && JSON.stringify(editedPlacements) !== JSON.stringify(baseline?.placements));
  const confirmLeave = useUnsavedChanges(dirty, action.pending);
  const selectedRackId = activeRackId ?? data?.racks[0]?.id ?? "";
  const selected = placements.find((placement) => placement.rackId === selectedRackId);
  const racks = useMemo(() => new Map(data?.racks.map((rack) => [rack.id, rack])), [data?.racks]);
  const selectedRack = racks.get(selectedRackId);
  const mapData = useMemo<RoomRackMapData | undefined>(() => {
    if (!data) return undefined;
    const occupancyBySlot = currentOccupancyIndex(data.occupancies);
    return {
      racks: data.racks,
      slots: data.slots,
      occupancyBySlot,
      occupancyStrains: data.occupancyStrains,
      roomName: room.name,
      roomSpecies: room.defaultSpecies || "",
      projectColors: roomProjectColors(data.slots, occupancyBySlot, token),
      today,
    };
  }, [data, room, today, token]);
  const editable = baseline && mapData?.racks.length ? { baseline, mapData } : undefined;

  function move(placement: RackPlacement) {
    if (action.isPending()) return;
    const current = placements.find((item) => item.rackId === placement.rackId);
    if (!rackPlacementFits(placement, placements, racks)) {
      setPlacementError("该位置超出摆放范围或与其他笼架重叠。");
      return;
    }
    setPlacementError("");
    if (
      current?.column === placement.column &&
      current.row === placement.row &&
      current.rotation === placement.rotation
    )
      return;
    setEditedPlacements(placements.map((item) => (item.rackId === placement.rackId ? placement : item)));
  }

  function close() {
    if (action.isPending()) return;
    void confirmLeave().then((leave) => {
      if (leave && !action.isPending()) onClose();
    });
  }

  return (
    <ModalShell ariaLabel="编辑笼架布局" width={880} busy={action.pending} onClose={close}>
      <div className="modal-shell-head">
        <Flex align="center" gap={4}>
          <h2>编辑笼架布局</h2>
          {editable ? (
            <HelpPopover label="编辑笼架布局说明">拖动笼架可调整位置。也可以选中笼架后逐格移动或旋转。</HelpPopover>
          ) : null}
        </Flex>
        <Button aria-label="关闭" size="small" disabled={action.pending} onClick={close}>
          关闭
        </Button>
      </div>
      {editable ? (
        <Flex vertical gap={16} className="modal-shell-body cage-room-layout-editor" data-feature="cages">
          <Flex align="center" justify="space-between" gap={8} wrap>
            <Typography.Text role="status">
              {selected && selectedRack
                ? `${selectedRack.name} · 第 ${selected.column * rackLayoutGridDivisions + 1} 列 · 第 ${selected.row * rackLayoutGridDivisions + 1} 行 · ${selected.rotation}°`
                : "请选择已布置的笼架"}
            </Typography.Text>
            <Flex gap={8} wrap>
              {directions.map(({ label, column, row, Icon }) => (
                <Tooltip key={label} title={label}>
                  <Button
                    aria-label={label}
                    icon={<Icon aria-hidden />}
                    disabled={!selected || action.pending}
                    onClick={() =>
                      selected &&
                      move({
                        ...selected,
                        column: selected.column + column / rackLayoutGridDivisions,
                        row: selected.row + row / rackLayoutGridDivisions,
                      })
                    }
                  />
                </Tooltip>
              ))}
              <Button
                icon={<RotateRightOutlined aria-hidden />}
                disabled={!selected || action.pending}
                onClick={() => selected && move({ ...selected, rotation: selected.rotation === 90 ? 0 : 90 })}
              >
                旋转 90°
              </Button>
            </Flex>
          </Flex>
          <RoomRackMap
            {...editable.mapData}
            placements={placements}
            selectedRackId={selectedRackId}
            onSelect={(id) => {
              if (selectedRackId !== id) setPlacementError("");
              setActiveRackId(id);
            }}
            onMove={move}
            disabled={action.pending}
          />
          {placementError ? <Alert type="warning" showIcon title={placementError} /> : null}
          {action.error ? <Alert role="alert" type="error" showIcon title={action.error} /> : null}
        </Flex>
      ) : (
        <div className="modal-shell-body">
          {query.isPending ? (
            <PageSkeleton compact label="笼架布局" variant="detail" />
          ) : query.isError ? (
            <PageState title="笼架布局读取失败" retry={() => void query.refetch()} />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前房间尚未创建笼架" />
          )}
        </div>
      )}
      <div className="modal-shell-actions">
        <Button disabled={action.pending} onClick={close}>
          取消
        </Button>
        {editable ? (
          <Button
            type="primary"
            loading={action.pending}
            disabled={action.pending}
            onClick={() => {
              void action.run(
                () => save.mutateAsync({ placements, expectedUpdatedAt: editable.baseline.updatedAt }),
                () => {
                  feedback.success("笼架布局已保存", room.name);
                  onClose();
                },
              );
            }}
          >
            保存布局
          </Button>
        ) : null}
      </div>
    </ModalShell>
  );
}
