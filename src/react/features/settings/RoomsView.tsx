import { Button as MobileButton, Collapse, List, Empty as MobileEmpty, Tag as MobileTag } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { SettingsPanel as Card } from "./components/SettingsPanel";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { Alert, Empty, Space, Tag, Typography } from "antd";

import { sortRoomsByName } from "../../../domain/rooms";
import { useInfrastructureStructure, useRackSlots } from "../../api/infrastructure";
import type { CageRack, CageRoom, CageSlot, InfrastructureStructure, SessionUser } from "../../api/contracts";
import { useDeleteRoom, useSaveInfrastructure } from "../../api/administration";
import { ConfirmDialog, ModalShell, PageSkeleton, PageState, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { ListRefreshStatus, ModalPresence } from "../../components/ui";
import { RoomRackLayoutEditor } from "../cages/components/RoomRackLayoutEditor";
import { RackEditor, RoomEditor } from "./components/RoomEditors";
import {
  checkManualSlotCodes,
  facilityLabel,
  generateSlots,
  newRackDraft,
  newRoomDraft,
  type RackNumberingDraft,
  type RoomDraft,
  slotKey,
} from "./model";

type DeleteTarget = { kind: "room" | "rack"; id: string; label: string };

function canEditLayout(user: SessionUser, roomId: string) {
  return user.role === "admin" || (user.role === "room_admin" && user.roomIds.includes(roomId));
}

export function RoomsView({ user }: { user: SessionUser }) {
  const feedback = useOperationFeedback();
  const query = useInfrastructureStructure();
  const structure = query.data;
  const orderedStructure = useMemo(
    () => structure && { ...structure, rooms: sortRoomsByName(structure.rooms) },
    [structure],
  );
  const save = useSaveInfrastructure();
  const removeRoom = useDeleteRoom();
  const [roomDraft, setRoomDraft] = useState<RoomDraft | null>(null);
  const [rackDraft, setRackDraft] = useState<CageRack | null>(null);
  const [layoutRoomId, setLayoutRoomId] = useState("");
  const [rackExisting, setRackExisting] = useState(false);
  const [slotSnapshot, setSlotSnapshot] = useState<{ rackId: string; items: CageSlot[] } | null>(null);
  const rackSlots = useRackSlots(rackExisting ? rackDraft?.id || "" : "");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const canManageRooms = user.role === "admin";
  useEffect(() => {
    if (rackExisting && rackDraft && !slotSnapshot && !rackSlots.isFetching && !rackSlots.isError && rackSlots.data) {
      setSlotSnapshot({ rackId: rackDraft.id, items: rackSlots.data.items });
    }
  }, [rackDraft, rackExisting, rackSlots.data, rackSlots.isError, rackSlots.isFetching, slotSnapshot]);
  const openRack = useCallback((rack: CageRack, existing: boolean) => {
    setSlotSnapshot(null);
    setRackExisting(existing);
    setRackDraft(rack);
  }, []);
  const editRoom = useCallback((room: CageRoom) => setRoomDraft({ ...room }), []);
  function closeRack() {
    setRackDraft(null);
    setSlotSnapshot(null);
    setRackExisting(false);
  }
  if (query.isPending)
    return (
      <section className="workspace-view">
        <WorkspaceToolbar ariaLabel="饲养间与笼架操作" title="饲养间与笼架" />
        <PageSkeleton label="基础设施" variant="detail" />
      </section>
    );
  if (!orderedStructure)
    return (
      <section className="workspace-view">
        <WorkspaceToolbar ariaLabel="饲养间与笼架操作" title="饲养间与笼架" />
        <PageState title="基础设施加载失败" retry={() => query.refetch()} />
      </section>
    );
  const { rooms: visibleRooms, racks: cageRacks } = orderedStructure;
  const layoutRoom = visibleRooms.find((room) => room.id === layoutRoomId && canEditLayout(user, room.id));
  async function persistRoom() {
    if (!roomDraft?.name.trim()) return;
    const exists = visibleRooms.some((room) => room.id === roomDraft.id);
    await save.mutateAsync(exists ? { roomUpdates: [roomDraft] } : { rooms: [roomDraft] });
    feedback.success(exists ? "饲养间已保存" : "饲养间已创建", roomDraft.name);
  }
  async function persistRack({ slotNumberStart, manualCodes }: RackNumberingDraft = {}) {
    if (!rackDraft?.roomId) return;
    const existing = rackExisting;
    const room = visibleRooms.find((item) => item.id === rackDraft.roomId);
    if (!room) return;
    if (existing && slotSnapshot?.rackId !== rackDraft.id) throw new Error("笼位尚未加载，请重试后保存");
    const existingSlots = existing ? slotSnapshot!.items : [];
    const rack = { ...rackDraft };
    if (slotNumberStart !== undefined) rack.slotNumberStart = slotNumberStart;
    if (manualCodes !== undefined) rack.slotNumbering = "manual";
    const nextSlots = generateSlots(rack, existingSlots, manualCodes);
    if (rack.slotNumbering === "manual") {
      const { missingCount, duplicates } = checkManualSlotCodes(nextSlots);
      if (missingCount || duplicates.size) throw new Error("请为每个笼位填写不同的编号");
    }
    const positions = new Set(nextSlots.map(slotKey));
    const oldPositions = new Set(existingSlots.map(slotKey));
    const slotCreates = nextSlots.filter((slot) => !oldPositions.has(slotKey(slot)));
    const slotDeletes = existingSlots.filter((slot) => !positions.has(slotKey(slot))).map((slot) => slot.id);
    const roomRacks = cageRacks.filter((rack) => rack.roomId === room.id);
    await save.mutateAsync(
      existing
        ? { rackUpdates: [rack], slots: slotCreates, slotDeletes }
        : {
            racks: [rack],
            slots: nextSlots,
            roomUpdates: [{ ...room, rackCount: roomRacks.length + 1 } as CageRoom],
          },
    );
    feedback.success(existing ? "笼架已保存" : "笼架已创建", rackDraft.name);
  }
  async function confirmDelete() {
    if (!deleteTarget) return;
    if (deleteTarget.kind === "room") await removeRoom.mutateAsync(deleteTarget.id);
    else {
      const rack = cageRacks.find((item) => item.id === deleteTarget.id);
      const room = visibleRooms.find((item) => item.id === rack?.roomId);
      const count = cageRacks.filter((item) => item.roomId === room?.id).length;
      await save.mutateAsync({
        rackDeletes: [deleteTarget.id],
        roomUpdates: room ? [{ ...room, rackCount: Math.max(count - 1, 0) } as CageRoom] : [],
      });
    }
    feedback.success(deleteTarget.kind === "room" ? "饲养间已删除" : "笼架已删除", deleteTarget.label);
  }
  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <WorkspaceToolbar
        ariaLabel="饲养间与笼架操作"
        title="饲养间与笼架"
        context={<ListRefreshStatus active={query.isFetching} />}
        responsiveActions={[
          {
            key: "create-rack",
            label: "新增笼架",
            icon: <ActionIcon name="create" />,
            disabled: !visibleRooms.length,
            onClick: () => openRack(newRackDraft(visibleRooms[0], cageRacks), false),
          },
        ]}
        primaryAction={
          canManageRooms ? (
            <Button icon={<ActionIcon name="create" />} type="primary" onClick={() => setRoomDraft(newRoomDraft())}>
              新增饲养间
            </Button>
          ) : undefined
        }
      />
      <div className="workspace-body settings-workspace-body">
        {query.isError ? (
          <Alert
            role="alert"
            showIcon
            type="error"
            title="基础设施更新失败，当前输入已保留"
            action={
              <Button
                icon={<ActionIcon name="refresh" />}
                loading={query.isFetching}
                onClick={() => void query.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : null}
        <RoomStructureList
          data={orderedStructure}
          user={user}
          onEditRoom={editRoom}
          onEditLayout={setLayoutRoomId}
          onOpenRack={openRack}
          onDelete={setDeleteTarget}
        />
      </div>
      <ModalPresence>
        {roomDraft ? (
          <RoomEditor
            key={roomDraft.id}
            draft={roomDraft}
            pending={save.isPending}
            onChange={setRoomDraft}
            onClose={() => setRoomDraft(null)}
            onSave={persistRoom}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {rackDraft && rackExisting && !slotSnapshot ? (
          <ModalShell ariaLabel="编辑笼架" className="settings-editor-modal" onClose={closeRack}>
            <div className="modal-shell-head">
              <h2>编辑笼架</h2>
              <Button onClick={closeRack}>关闭</Button>
            </div>
            <div className="modal-shell-body">
              {rackSlots.isError ? (
                <PageState title="笼位读取失败" retry={() => void rackSlots.refetch()} />
              ) : (
                <PageSkeleton compact label="笼位" variant="detail" />
              )}
            </div>
          </ModalShell>
        ) : rackDraft ? (
          <RackEditor
            key={rackDraft.id}
            draft={rackDraft}
            existing={rackExisting}
            existingSlots={slotSnapshot?.items}
            rooms={visibleRooms}
            pending={save.isPending}
            onChange={setRackDraft}
            onClose={closeRack}
            onSave={persistRack}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {layoutRoom ? (
          <RoomRackLayoutEditor key={layoutRoom.id} room={layoutRoom} onClose={() => setLayoutRoomId("")} />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {deleteTarget ? (
          <ConfirmDialog
            key={deleteTarget.id}
            title={`删除${deleteTarget.kind === "room" ? "饲养间" : "笼架"}`}
            message={`确认删除“${deleteTarget.label}”？关联笼位将同步移除，占用历史继续保留。`}
            confirmLabel="确认删除"
            danger
            pending={save.isPending || removeRoom.isPending}
            onCancel={() => setDeleteTarget(null)}
            onConfirm={confirmDelete}
          />
        ) : null}
      </ModalPresence>
    </section>
  );
}

const RoomStructureList = memo(function RoomStructureList({
  data,
  user,
  onEditRoom,
  onEditLayout,
  onOpenRack,
  onDelete,
}: {
  data: InfrastructureStructure;
  user: SessionUser;
  onEditRoom: (room: CageRoom) => void;
  onEditLayout: (roomId: string) => void;
  onOpenRack: (rack: CageRack, existing: boolean) => void;
  onDelete: (target: DeleteTarget) => void;
}) {
  const canManageRooms = user.role === "admin";
  const mobile = useIsMobileLayout();
  const { rooms: visibleRooms, racks: cageRacks, roomSummaries, rackSummaries } = data;
  const [search, setSearch] = useState("");
  const keyword = mobile ? "" : search.trim().toLowerCase();
  const matches = keyword
    ? visibleRooms.filter((room) =>
        [room.name, room.area, room.roomManager, facilityLabel(room.facility)].some((value) =>
          value?.toLowerCase().includes(keyword),
        ),
      )
    : visibleRooms;
  const racksByRoom = useMemo(() => {
    const groups = new Map<string, CageRack[]>();
    for (const rack of cageRacks) {
      const group = groups.get(rack.roomId);
      if (group) group.push(rack);
      else groups.set(rack.roomId, [rack]);
    }
    return groups;
  }, [cageRacks]);
  const summaryByRack = useMemo(() => {
    const summaries = new Map<string, InfrastructureStructure["rackSummaries"][number]>();
    for (const summary of rackSummaries) {
      // Preserve the previous find() behavior if legacy input repeats a key.
      if (!summaries.has(summary.rackId)) summaries.set(summary.rackId, summary);
    }
    return summaries;
  }, [rackSummaries]);
  const summary = `${visibleRooms.length} 间 · ${cageRacks.length} 架 · ${roomSummaries.reduce((total, room) => total + room.slotCount, 0)} 笼位`;
  return (
    <Card
      className="settings-rooms-card"
      title={
        mobile ? undefined : (
          <Input
            type="search"
            allowClear
            prefix={<ActionIcon name="search" />}
            className="settings-room-search"
            aria-label="检索饲养间"
            placeholder="饲养间、区域、设施或管理员"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )
      }
      extra={
        mobile ? (
          <MobileTag color="primary" fill="outline">
            {summary}
          </MobileTag>
        ) : (
          <Tag color="processing" aria-live="polite">
            {keyword ? `匹配 ${matches.length} / ${visibleRooms.length} 间` : summary}
          </Tag>
        )
      }
    >
      <div className="settings-room-results">
        {matches.length ? (
          matches.map((room) => {
            const roomRacks = racksByRoom.get(room.id) || [];
            return (
              <Card key={room.id} className="settings-room-card" size="small" style={{ width: "100%" }}>
                <div className="settings-room-content">
                  <div className="settings-room-header">
                    <div>
                      <Typography.Text strong className="settings-room-name">
                        {room.name}
                      </Typography.Text>
                      <Typography.Paragraph type="secondary">
                        {room.area || "未设置区域"} · {facilityLabel(room.facility)} · 房间管理员：
                        {room.roomManager || "未设置"}
                      </Typography.Paragraph>
                    </div>
                    <Space wrap>
                      {canManageRooms ? <Button onClick={() => onEditRoom(room)}>编辑房间</Button> : null}
                      {roomRacks.length > 0 && canEditLayout(user, room.id) ? (
                        <Button icon={<ActionIcon name="edit" />} onClick={() => onEditLayout(room.id)}>
                          编辑布局
                        </Button>
                      ) : null}
                      {canManageRooms && visibleRooms.length > 1 ? (
                        <Button
                          danger
                          type="link"
                          onClick={() => onDelete({ kind: "room", id: room.id, label: room.name })}
                        >
                          删除
                        </Button>
                      ) : null}
                    </Space>
                  </div>
                  <RoomRacks count={roomRacks.length} roomName={room.name}>
                    {roomRacks.length ? (
                      roomRacks.map((rack) => (
                        <RackRow key={rack.id}>
                          <div className="settings-rack-description">
                            <Typography.Text strong>笼架 {rack.index}</Typography.Text>
                            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                              {rack.rows} 行 × {rack.cols} 列 · {summaryByRack.get(rack.id)?.slotCount ?? 0} 笼位
                            </Typography.Paragraph>
                          </div>
                          <Space>
                            <Button onClick={() => onOpenRack({ ...rack }, true)}>编辑</Button>
                            <Button
                              danger
                              type="link"
                              onClick={() =>
                                onDelete({
                                  kind: "rack",
                                  id: rack.id,
                                  label: `${room.name} 笼架 ${rack.index}`,
                                })
                              }
                            >
                              删除
                            </Button>
                          </Space>
                        </RackRow>
                      ))
                    ) : (
                      <Typography.Text type="secondary">当前房间尚未创建笼架。</Typography.Text>
                    )}
                  </RoomRacks>
                  <Button
                    block
                    icon={<ActionIcon name="create" />}
                    onClick={() => onOpenRack(newRackDraft(room, cageRacks), false)}
                  >
                    在此房间新增笼架
                  </Button>
                </div>
              </Card>
            );
          })
        ) : mobile ? (
          <MobileEmpty description="当前没有可管理的饲养间。" />
        ) : (
          <Empty description={keyword ? "没有匹配的饲养间，请修改或清空检索条件。" : "当前没有可管理的饲养间。"} />
        )}
      </div>
    </Card>
  );
});

function RoomRacks({ count, roomName, children }: { count: number; roomName: string; children: React.ReactNode }) {
  const mobile = useIsMobileLayout();
  const [expanded, setExpanded] = useState<string[]>([]);
  if (!mobile || !count) return <div className="settings-rack-list">{children}</div>;
  return (
    <Collapse className="mobile-settings-racks" activeKey={expanded} onChange={setExpanded}>
      <Collapse.Panel
        key="racks"
        title={
          <MobileButton
            block
            fill="none"
            color="primary"
            aria-label={`${roomName} 的 ${count} 个笼架`}
            aria-expanded={expanded.length > 0}
          >
            {expanded.length ? "收起" : "查看"} {count} 个笼架
          </MobileButton>
        }
      >
        <div inert={!expanded.length}>
          <List>{children}</List>
        </div>
      </Collapse.Panel>
    </Collapse>
  );
}

function RackRow({ children }: { children: React.ReactNode }) {
  const mobile = useIsMobileLayout();
  if (mobile) return <List.Item>{children}</List.Item>;
  return <div className="settings-rack-row">{children}</div>;
}
