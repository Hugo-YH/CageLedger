import { CageLocationSelect } from "./components/CageLocationSelect";
import { Empty as MobileEmpty } from "antd-mobile";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CompressOutlined, ExpandOutlined, ZoomInOutlined, ZoomOutOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Empty, Flex, Tooltip, Typography, theme } from "antd";

import { useRooms, useRoomWorkspace } from "../../api/infrastructure";
import { RoomDirectory } from "./components/RoomDirectory";
import { facilityLabels, roomFacility } from "./roomFacility";
import type { AssistantRoom, AssistantTarget } from "../../../contracts/assistant";
import { cageCode, currentOccupancyIndex } from "../../../domain/cages";
import { localToday } from "../../../domain/iacucValidity";
import { arrangeRoomRacks } from "../../../domain/rackLayout";
import { sortRoomsByName } from "../../../domain/rooms";
import { BatchSlotEditor, PlacementDrawer, SlotEditor } from "./components/CageWorkspaceComponents";
import { CageEmpty, CageLoading } from "./components/CageViewPrimitives";
import { RoomRackLegend } from "./components/RoomRackLegend";
import { RoomRackMap } from "./components/RoomRackMap";
import { RoomRackDetails } from "./components/RoomRackDetails";
import { MoveOccupancyDialog, type OccupancyMoveSource } from "./components/MoveOccupancyDialog";
import { useCageSlotDrag } from "./components/useCageSlotDrag";
import { roomProjectColors } from "./components/roomProjectColors";
import { PageState, WorkspaceToolbar } from "../../components/WorkspaceUi";
import { ActionButton, HelpPopover, ListRefreshStatus, ModalPresence } from "../../components/ui";
import type { ResponsiveAction } from "../../components/ui/CommandBar";
import { MobilePageActions, type MobilePageAction } from "../../components/ui/MobilePageActions";
import { useReservePlacement } from "../../api/cages";
import { useLatestRequest } from "../../hooks/useLatestRequest";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useSelectionScope } from "../../hooks/useSelectionScope";

const zoomLevels = [1, 2, 3];
const detailZoomLevel = zoomLevels.length - 1;
type MapDestination = { rackId: string; focus: boolean } | { center: [number, number]; pointer?: [number, number] };
type MapTransition = { destination?: MapDestination; previousBounds?: DOMRect };

function panRoomMap(map: HTMLElement, destination: MapDestination) {
  const bounds = map.getBoundingClientRect();
  if ("rackId" in destination) {
    const rack = [...map.querySelectorAll<HTMLElement>("[data-rack-id]")].find(
      (item) => item.dataset.rackId === destination.rackId,
    );
    if (!rack) return;
    const target = rack.getBoundingClientRect();
    const controls = map.nextElementSibling?.getBoundingClientRect();
    const topPadding = controls && controls.left < bounds.right ? controls.bottom - bounds.top + 8 : 8;
    map.scrollLeft += target.left - bounds.left - Math.max(0, (map.clientWidth - target.width) / 2);
    map.scrollTop += target.top - bounds.top - topPadding;
    if (destination.focus) {
      const heading = rack instanceof HTMLButtonElement ? rack : rack.querySelector("button");
      heading?.focus({ preventScroll: true });
    }
  } else if (map.firstElementChild) {
    const board = map.firstElementChild.getBoundingClientRect();
    const x = destination.pointer?.[0] ?? bounds.left + map.clientWidth / 2;
    const y = destination.pointer?.[1] ?? bounds.top + map.clientHeight / 2;
    map.scrollLeft += board.left + destination.center[0] * board.width - x;
    map.scrollTop += board.top + destination.center[1] * board.height - y;
  }
}

function animateRoomMap(board: Element, before: DOMRect, timing: KeyframeAnimationOptions) {
  if (typeof board.animate !== "function") return null;
  const after = board.getBoundingClientRect();
  if (!before.width || !before.height || !after.width || !after.height) return null;
  const translate = `translate(${before.left - after.left}px, ${before.top - after.top}px)`;
  const scale = `scale(${before.width / after.width}, ${before.height / after.height})`;
  return board.animate(
    [
      { transformOrigin: "0 0", transform: `${translate} ${scale}` },
      { transformOrigin: "0 0", transform: "none" },
    ],
    timing,
  );
}

export function CagesView({
  target,
  onRoomChange,
}: {
  target?: AssistantTarget;
  onRoomChange?: (room?: AssistantRoom) => void;
}) {
  const feedback = useOperationFeedback();
  const { token } = theme.useToken();
  const mobile = useMediaQuery("(width < 768px)");
  const finePointer = useMediaQuery("(hover: hover) and (pointer: fine)");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const summary = useRooms();
  const rooms = summary.data?.items;
  const [facility, setFacility] = useState("");
  const [roomId, setRoomId] = useState(target?.roomId ?? "");
  const facilities = [...new Set(rooms?.map(roomFacility))];
  const activeFacility = facilities.includes(facility) ? facility : "";
  const visibleRooms = useMemo(
    () =>
      sortRoomsByName((activeFacility ? rooms?.filter((room) => roomFacility(room) === activeFacility) : rooms) ?? []),
    [activeFacility, rooms],
  );
  const selectedRoomId = visibleRooms.some((room) => room.id === roomId) ? roomId : "";
  const selectedRoom = visibleRooms.find((room) => room.id === selectedRoomId);
  const roomName = selectedRoom?.name;
  useEffect(() => {
    onRoomChange?.(selectedRoomId && roomName ? { id: selectedRoomId, name: roomName } : undefined);
    return () => onRoomChange?.(undefined);
  }, [onRoomChange, selectedRoomId, roomName]);
  const roomQuery = useRoomWorkspace(selectedRoomId, "cages");
  const data = roomQuery.data;
  const racks = useMemo(
    () => (data?.racks || []).filter((rack) => rack.roomId === selectedRoomId),
    [data?.racks, selectedRoomId],
  );
  const [rackId, setRackId] = useState("");
  const selectedRack = racks.find((rack) => rack.id === rackId);
  const [rackDetailsOpen, setRackDetailsOpen] = useState(false);
  const rackDetailsTrigger = useRef<HTMLElement | null>(null);
  const [expandedRoomId, setExpandedRoomId] = useState("");
  const fullscreen = Boolean(selectedRoomId && expandedRoomId === selectedRoomId && racks.length);
  const touchMap = mobile || fullscreen;
  const expandMapButton = useRef<HTMLButtonElement>(null);
  const closeMapButton = useRef<HTMLButtonElement>(null);
  const restoreExpandFocus = useRef(false);
  const roomMap = useRef<HTMLDivElement>(null);
  const mapTransition = useRef<MapTransition | null>(null);
  const mapAnimation = useRef<Animation | null>(null);
  const [zoomLevel, setZoomLevel] = useState(0);
  const [selectedSlotId, setSelectedSlotId] = useState("");
  const [selectedSlotIds, setSelectedSlotIds] = useState<string[]>([]);
  const [batchMode, setBatchMode] = useState(false);
  const [batchEditorOpen, setBatchEditorOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [locatedTaskId, setLocatedTaskId] = useState("");
  const [tasksOpen, setTasksOpen] = useState(false);
  const [reservationError, setReservationError] = useState("");
  const [moveIntent, setMoveIntent] = useState<{ source: OccupancyMoveSource; initialTargetId?: string } | null>(null);
  const appliedTarget = useRef<AssistantTarget>(undefined);
  const slots = useMemo(
    () => (data?.slots || []).filter((slot) => slot.rackId === selectedRack?.id),
    [data?.slots, selectedRack?.id],
  );
  const selectedSlot = slots.find((slot) => slot.id === selectedSlotId) || null;
  const occupancies = data?.occupancies || [];
  const occupancyBySlot = useMemo(() => currentOccupancyIndex(data?.occupancies || []), [data?.occupancies]);
  const selectedOccupancy = occupancyBySlot.get(selectedSlotId) ?? null;
  const racksById = useMemo(() => new Map(racks.map((rack) => [rack.id, rack])), [racks]);
  const roomSlots = useMemo(
    () => new Map((data?.slots || []).filter((slot) => racksById.has(slot.rackId)).map((slot) => [slot.id, slot])),
    [data?.slots, racksById],
  );
  const freeSlots = useMemo(() => {
    let free = 0;
    for (const slot of roomSlots.values()) if (slot.status === "empty") free++;
    return free;
  }, [roomSlots]);
  const normalSlotMode = !batchMode && !selectedTaskId && !batchEditorOpen && !tasksOpen;
  const move = normalSlotMode && moveIntent?.source.roomId === selectedRoomId ? moveIntent : null;
  const allowMove = normalSlotMode && Boolean(data) && !roomQuery.isError && !roomQuery.isFetching;

  function sourceForSlot(slotId: string): OccupancyMoveSource | undefined {
    const slot = roomSlots.get(slotId);
    const rack = slot && racksById.get(slot.rackId);
    const occupancy = occupancyBySlot.get(slotId);
    if (!slot || !rack || occupancy?.status !== "active" || !occupancy.updatedAt) return;
    return {
      roomId: selectedRoomId,
      fromSlotId: slot.id,
      sourceCode: cageCode(slot, rack.index, roomName),
      occupancyId: occupancy.id,
      expectedUpdatedAt: occupancy.updatedAt,
    };
  }

  function emptyDestination(slotId: string) {
    return roomSlots.get(slotId)?.status === "empty" && !occupancyBySlot.has(slotId);
  }

  const movableSlots = finePointer && allowMove && !selectedSlot && !move;
  const drag = useCageSlotDrag({
    enabled: movableSlots,
    roomId: selectedRoomId,
    sourceForSlot,
    canDropAt: emptyDestination,
    onDrop: (source, initialTargetId) => setMoveIntent({ source, initialTargetId }),
  });
  const projectColors = useMemo(
    () => roomProjectColors(data?.slots || [], occupancyBySlot, token),
    [data?.slots, occupancyBySlot, token],
  );
  const placements = useMemo(
    () => arrangeRoomRacks(racks, data?.rackLayout?.placements || []),
    [racks, data?.rackLayout],
  );
  const today = localToday();
  const selectedSlotIdSet = useMemo(() => new Set(selectedSlotIds), [selectedSlotIds]);
  const selectedSlots = useMemo(
    () => slots.filter((slot) => selectedSlotIdSet.has(slot.id)),
    [slots, selectedSlotIdSet],
  );
  const tasks = useMemo(
    () =>
      (data?.placementTasks || []).filter(
        (task) => task.targetRoomId === selectedRoomId && task.status !== "active" && task.status !== "cancelled",
      ),
    [data?.placementTasks, selectedRoomId],
  );
  const selectSlot = useCallback(
    (slot: (typeof slots)[number]) => {
      if (batchMode)
        setSelectedSlotIds((current) =>
          current.includes(slot.id) ? current.filter((id) => id !== slot.id) : [...current, slot.id],
        );
      else setSelectedSlotId(slot.id);
    },
    [batchMode, setSelectedSlotId, setSelectedSlotIds],
  );
  const mapData = {
    racks,
    slots: data?.slots || [],
    occupancyBySlot,
    occupancyStrains: data?.occupancyStrains,
    roomName: selectedRoom?.name || "",
    roomSpecies: selectedRoom?.defaultSpecies || "",
    projectColors,
    today,
  };

  const reserve = useReservePlacement(selectedRoomId);
  const scopeOperations = useLatestRequest();
  const selectedTask = tasks.find((task) => task.id === selectedTaskId);
  const selectedCount = batchMode ? selectedSlotIds.length : Number(Boolean(selectedSlot));
  const hasSelection = selectedCount > 0;
  const clearRackSelection = useCallback(() => {
    scopeOperations.invalidate();
    setReservationError("");
    setSelectedSlotId("");
    setSelectedSlotIds([]);
    setBatchEditorOpen(false);
    setMoveIntent(null);
  }, [scopeOperations, setBatchEditorOpen, setMoveIntent, setReservationError, setSelectedSlotId, setSelectedSlotIds]);

  const changeRack = useCallback(
    (id: string) => {
      if (id === rackId) return;
      if (hasSelection) void feedback.message.info("范围已变化，已清空选择");
      clearRackSelection();
      setRackId(id);
    },
    [clearRackSelection, feedback, hasSelection, rackId, setRackId],
  );
  const selectRoomMapSlot = useCallback(
    (slot: (typeof slots)[number]) => {
      changeRack(slot.rackId);
      setRackDetailsOpen(false);
      selectSlot(slot);
    },
    [changeRack, selectSlot, setRackDetailsOpen],
  );

  useLayoutEffect(() => {
    if (reducedMotion) {
      mapAnimation.current?.cancel();
      mapAnimation.current = null;
    }
    const transition = mapTransition.current;
    mapTransition.current = null;
    const map = roomMap.current;
    if (!map || !transition) return;
    if (transition.destination) panRoomMap(map, transition.destination);
    const board = map.firstElementChild;
    if (!reducedMotion && board && transition.previousBounds) {
      mapAnimation.current = animateRoomMap(board, transition.previousBounds, {
        duration: Number.parseFloat(token.motionDurationMid) * 1000,
        easing: token.motionEaseOut,
      });
    }
  }, [zoomLevel, reducedMotion, token.motionDurationMid, token.motionEaseOut]);

  useEffect(() => () => mapAnimation.current?.cancel(), []);

  useLayoutEffect(() => {
    if (fullscreen) closeMapButton.current?.focus({ preventScroll: true });
    else if (restoreExpandFocus.current) {
      restoreExpandFocus.current = false;
      (expandMapButton.current ?? roomMap.current)?.focus({ preventScroll: true });
    }
  }, [fullscreen]);

  const expandRoomMap = useCallback(() => {
    if (mobile && !fullscreen) setExpandedRoomId(selectedRoomId);
  }, [fullscreen, mobile, selectedRoomId]);

  function closeFullscreen() {
    restoreExpandFocus.current = true;
    setExpandedRoomId("");
  }

  const dismissFullscreenOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !rackDetailsOpen &&
      !(selectedSlot && !selectedTaskId) &&
      !batchEditorOpen &&
      !tasksOpen &&
      event.target instanceof Element &&
      event.target.closest("[data-cage-map-fullscreen]")
    ) {
      event.preventDefault();
      closeFullscreen();
    }
  });

  useEffect(() => {
    if (!fullscreen) return;
    document.addEventListener("keydown", dismissFullscreenOnEscape);
    return () => document.removeEventListener("keydown", dismissFullscreenOnEscape);
  }, [fullscreen]);

  function navigateRoomMap(level: number, destination?: MapDestination, pointer?: [number, number]) {
    const map = roomMap.current;
    const previousBounds = map?.firstElementChild?.getBoundingClientRect();
    if (map && !destination && map.firstElementChild) {
      const bounds = map.getBoundingClientRect();
      if (pointer && (pointer[0] < bounds.left || pointer[0] > bounds.right)) pointer = undefined;
      const x = pointer?.[0] ?? bounds.left + map.clientWidth / 2;
      const y = pointer?.[1] ?? bounds.top + map.clientHeight / 2;
      const board = map.firstElementChild.getBoundingClientRect();
      if (!pointer && level > zoomLevel) {
        let nearest = Infinity;
        for (const rack of map.querySelectorAll<HTMLElement>("[data-rack-id]")) {
          const target = rack.getBoundingClientRect();
          const distance = Math.hypot(target.left + target.width / 2 - x, target.top + target.height / 2 - y);
          if (distance < nearest && rack.dataset.rackId) {
            nearest = distance;
            destination = { rackId: rack.dataset.rackId, focus: false };
          }
        }
      }
      if (!destination && board.width && board.height) {
        destination = { center: [(x - board.left) / board.width, (y - board.top) / board.height], pointer };
      }
    }
    mapAnimation.current?.cancel();
    mapAnimation.current = null;
    if (level === zoomLevel) {
      if (map && destination) panRoomMap(map, destination);
      return;
    }
    if (touchMap && normalSlotMode && !selectedSlot && level !== detailZoomLevel) setRackId("");
    mapTransition.current = { destination, previousBounds };
    setZoomLevel(level);
  }

  function changeRoom(id: string) {
    setRoomId(id);
    if (id === selectedRoomId) return;
    setExpandedRoomId("");
    setRackId("");
    setRackDetailsOpen(false);
    rackDetailsTrigger.current = null;
    mapTransition.current = null;
    mapAnimation.current?.cancel();
    mapAnimation.current = null;
    setZoomLevel(0);
    setSelectedTaskId("");
    setLocatedTaskId("");
    setTasksOpen(false);
    if (!id) setBatchMode(false);
  }

  function changeFacility(value: string) {
    setFacility(value);
    if (value && selectedRoom && roomFacility(selectedRoom) !== value) changeRoom("");
  }

  function showRackDetails(id = selectedRack?.id, trigger: HTMLElement | null = null) {
    if (!id) return;
    if (placements.some((placement) => placement.rackId === id)) {
      if (touchMap || batchMode || selectedTask) changeRack(id);
      setRackDetailsOpen(false);
      navigateRoomMap(detailZoomLevel, { rackId: id, focus: true });
    } else {
      changeRack(id);
      rackDetailsTrigger.current = trigger;
      setRackDetailsOpen(true);
    }
  }

  const closeRackDetails = useCallback(() => {
    setRackDetailsOpen(false);
    const trigger = rackDetailsTrigger.current;
    (trigger?.isConnected ? trigger : roomMap.current)?.focus();
    rackDetailsTrigger.current = null;
  }, []);

  function clearSelection() {
    clearRackSelection();
    setSelectedTaskId("");
    setTasksOpen(false);
  }
  useSelectionScope(selectedRoomId, clearRackSelection, Boolean(selectedSlotId || move) || selectedSlotIds.length > 0);

  async function reserveSelected() {
    if (!selectedTask || !selectedSlot || !selectedRack || selectedSlot.status !== "empty") return;
    const isCurrent = scopeOperations.begin();
    setReservationError("");
    // Capture the selected targets before the write; changing rooms only clears the UI selection.
    const task = selectedTask;
    const slot = selectedSlot;
    const code = cageCode(slot, selectedRack.index, selectedRoom?.name || "");
    try {
      await reserve.mutateAsync({ taskId: task.id, slotId: slot.id });
      if (isCurrent()) {
        feedback.success("笼位已预留", `${task.batchNo} · ${code}`);
        clearSelection();
      }
    } catch (error) {
      if (isCurrent()) setReservationError(error instanceof Error ? error.message : "预留失败");
    }
  }
  useEffect(() => {
    if (data && rackId && !selectedRack) {
      clearRackSelection();
      setRackId("");
      setRackDetailsOpen(false);
    }
  }, [clearRackSelection, data, rackId, selectedRack]);

  const applyTarget = useEffectEvent((next: AssistantTarget) => {
    const targetRoomId = next.roomId;
    if (!targetRoomId || !rooms?.some((room) => room.id === targetRoomId)) {
      appliedTarget.current = next;
      void feedback.message.warning("该饲养间当前不可用，请重新查询。");
      return;
    }
    if (selectedRoomId !== targetRoomId) {
      setFacility("");
      changeRoom(targetRoomId);
      return;
    }
    if (!data) return;
    appliedTarget.current = next;
    clearSelection();
    setBatchMode(false);
    setLocatedTaskId("");
    setRackDetailsOpen(false);

    if (next.taskId && tasks.some((task) => task.id === next.taskId)) {
      setLocatedTaskId(next.taskId);
      setTasksOpen(true);
      return;
    }
    const slot = next.slotId ? data.slots.find((item) => item.id === next.slotId) : undefined;
    const rack = racks.find((item) => item.id === (slot?.rackId ?? next.rackId));
    if (rack) showRackDetails(rack.id);
    if (slot && rack) {
      setRackId(rack.id);
      setSelectedSlotId(slot.id);
    }
    if ((next.taskId && !slot) || (next.slotId && !slot) || (next.rackId && !rack))
      void feedback.message.info("该记录当前不可用，已打开对应饲养间。");
  });

  useEffect(() => {
    if (target?.roomId && rooms && appliedTarget.current !== target) applyTarget(target);
  }, [target, rooms, selectedRoomId, data]);

  if (summary.isPending) return <CageLoading />;
  if (summary.isError && !rooms?.length) {
    return <PageState title="饲养间加载失败" detail="请重试加载饲养间信息。" retry={() => void summary.refetch()} />;
  }
  if (!rooms?.length) {
    return (
      <>
        <WorkspaceToolbar
          title="笼位管理"
          ariaLabel="笼位图操作"
          context={<ListRefreshStatus active={summary.isFetching} />}
        />
        <CageEmpty />
      </>
    );
  }

  const toolbarContext = selectedTask
    ? `${selectedTask.batchNo} · ${
        selectedSlot?.status === "empty" && selectedRack
          ? `预留到 ${cageCode(selectedSlot, selectedRack.index, selectedRoom?.name || "")}`
          : selectedRack && (rackDetailsOpen || zoomLevel === detailZoomLevel)
            ? `${selectedRack.name} · 请选择空笼位`
            : "请在房间图选择笼架"
      }`
    : batchMode
      ? `多选录入 · ${selectedRack?.name ?? "请在房间图选择笼架"}`
      : "单笼录入";
  const inRack = rackDetailsOpen || zoomLevel === detailZoomLevel;
  const canStartBatch = roomSlots.size > 0 && (inRack || tasks.length > 0);
  const placementAction: ResponsiveAction = {
    key: "placement-tasks",
    label: data ? `待进驻 ${tasks.length}` : "待进驻",
    icon: <ActionIcon name="select" />,
    disabled: !data,
    onClick: () => {
      setLocatedTaskId("");
      setTasksOpen(true);
    },
  };
  const cancelReservationAction: ResponsiveAction = {
    key: "cancel-reservation",
    label: "取消预留",
    icon: <ActionIcon name="undo" />,
    onClick: clearSelection,
  };
  const batchModeAction: ResponsiveAction = {
    key: "batch-mode",
    label: batchMode ? "退出多选" : "多选录入",
    icon: <ActionIcon name={batchMode ? "clear" : "select"} />,
    pressed: batchMode,
    disabled: !data && !batchMode,
    onClick: () => {
      clearSelection();
      setBatchMode((value) => !value);
      if (!batchMode && !(touchMap && inRack)) {
        setRackId("");
        setRackDetailsOpen(false);
      }
    },
  };
  const selectRackAction: ResponsiveAction = {
    key: "select-rack",
    label: "全选当前",
    icon: <ActionIcon name="select" />,
    disabled: !slots.length || roomQuery.isFetching,
    onClick: (trigger) => {
      showRackDetails(undefined, trigger);
      setSelectedSlotIds(slots.map((slot) => slot.id));
    },
  };
  const responsiveActions: ResponsiveAction[] = [
    ...(!touchMap || tasks.length ? [placementAction] : []),
    ...(selectedTask ? [cancelReservationAction] : !touchMap || batchMode || canStartBatch ? [batchModeAction] : []),
    ...(batchMode ? [selectRackAction] : []),
  ];
  const primaryAction: MobilePageAction | null = selectedTask
    ? {
        key: "confirm-reservation",
        label: "确认预留",
        icon: <ActionIcon name="reserve" />,
        disabled: !selectedSlot || selectedSlot.status !== "empty" || reserve.isPending,
        loading: reserve.isPending,
        onClick: () => void reserveSelected(),
      }
    : batchMode
      ? {
          key: "batch-edit",
          label: "批量编辑",
          icon: <ActionIcon name="edit" />,
          disabled: !selectedSlotIds.length,
          onClick: () => setBatchEditorOpen(true),
        }
      : null;
  const fullscreenActions = [
    ...responsiveActions,
    ...(hasSelection || reserve.isPending
      ? [
          {
            key: "clear-selection",
            label: "清空选择",
            icon: <ActionIcon name="clear" />,
            onClick: clearSelection,
          },
        ]
      : []),
    ...(primaryAction ? [primaryAction] : []),
  ];
  const moveSource = move && sourceForSlot(move.source.fromSlotId);
  const selectedMoveSource = allowMove && selectedSlot ? sourceForSlot(selectedSlot.id) : undefined;
  const moveDestinations = move
    ? [...roomSlots.values()]
        .filter((slot) => slot.id !== move.source.fromSlotId && emptyDestination(slot.id))
        .map((slot) => ({ value: slot.id, label: cageCode(slot, racksById.get(slot.rackId)?.index, roomName) }))
        .sort((left, right) => left.label.localeCompare(right.label, "zh-CN", { numeric: true }))
    : [];

  return (
    <section
      className="workspace-view cage-workspace react-cage-view"
      data-feature="cages"
      data-cage-map-fullscreen={fullscreen || undefined}
      {...drag.events}
    >
      {fullscreen ? (
        <MobilePageActions
          actions={fullscreenActions}
          label="笼位图操作"
          context={
            batchMode || selectedTask ? (
              <>
                <div>{toolbarContext}</div>
                {(selectedCount > 0 || reserve.isPending) && (
                  <div aria-live="polite">
                    已选 {selectedCount} 项{reserve.isPending ? " · 正在处理…" : ""}
                  </div>
                )}
              </>
            ) : undefined
          }
        />
      ) : (
        <WorkspaceToolbar
          ariaLabel="笼位图操作"
          title="笼位管理"
          sticky={selectedTaskId ? true : "selection"}
          context={<span>{toolbarContext}</span>}
          selection={{ count: selectedCount, onClear: clearSelection, pending: reserve.isPending }}
          responsiveActions={responsiveActions}
          primaryAction={
            primaryAction && (
              <ActionButton
                icon={primaryAction.icon}
                disabled={primaryAction.disabled}
                loading={primaryAction.loading}
                tone="primary"
                onClick={(event) => primaryAction.onClick(event.currentTarget)}
              >
                {primaryAction.label}
              </ActionButton>
            )
          }
        />
      )}
      {summary.isError ? (
        <Alert
          type="error"
          showIcon
          title="饲养间更新失败，暂显示上次结果"
          action={
            <Button
              icon={<ActionIcon name="refresh" />}
              loading={summary.isFetching}
              onClick={() => void summary.refetch()}
            >
              重试
            </Button>
          }
        />
      ) : null}
      <div className="workspace-body cage-workspace-body">
        <Flex className="cage-room-content" vertical gap={16}>
          {reservationError ? <Alert role="alert" type="error" showIcon title={reservationError} /> : null}
          {roomQuery.isError && data ? (
            <Alert
              type="error"
              showIcon
              title="笼位信息更新失败，暂显示上次结果"
              action={
                <Button
                  icon={<ActionIcon name="refresh" />}
                  loading={roomQuery.isFetching}
                  onClick={() => void roomQuery.refetch()}
                >
                  重试
                </Button>
              }
            />
          ) : null}
          <Card
            className="cage-room-workbench cage-room-panel"
            classNames={{ body: "cage-room-body" }}
            title={
              <Flex className="cage-room-heading" align="center" gap={8} wrap>
                <div className="cage-room-filters">
                  <div className="cage-room-filter-field">
                    <label htmlFor="cages-facility-select">设施</label>
                    <CageLocationSelect
                      aria-label="设施"
                      className="cage-facility-select"
                      id="cages-facility-select"
                      options={[
                        { label: "全部设施", value: "" },
                        ...facilities.map((value) => ({ label: facilityLabels[value] || value, value })),
                      ]}
                      value={activeFacility}
                      onChange={changeFacility}
                    />
                  </div>
                  <div className="cage-room-filter-field">
                    <h3 className="cage-room-panel-title">饲养间</h3>
                    <CageLocationSelect
                      aria-label="房间"
                      className="cage-room-select"
                      id="cages-room-select"
                      options={[
                        { label: "请选择", value: "" },
                        ...visibleRooms.map((room) => ({ label: room.name, value: room.id })),
                      ]}
                      value={selectedRoomId}
                      onChange={changeRoom}
                    />
                  </div>
                </div>
                {data && !mobile ? (
                  <Flex className="cage-room-stats" align="center" gap={8} wrap>
                    <Typography.Text type="secondary">{racks.length} 个笼架</Typography.Text>
                    <Typography.Text type="secondary">{roomSlots.size} 个笼位</Typography.Text>
                    <Typography.Text strong>{freeSlots} 个空位</Typography.Text>
                    {racks.length ? (
                      <HelpPopover label="房间图操作说明">
                        <div>{zoomLevel === detailZoomLevel ? "点击笼位操作。" : "点击笼架查看详情。"}</div>
                        <div>放大到 300% 后，在同一笼架内用方向键移动焦点，按 Enter 选择笼位，按 Esc 返回全图。</div>
                      </HelpPopover>
                    ) : null}
                  </Flex>
                ) : null}
                <ListRefreshStatus active={roomQuery.isFetching && Boolean(data)} />
              </Flex>
            }
            variant={fullscreen ? "borderless" : undefined}
            styles={{
              header: { display: fullscreen ? "none" : undefined, paddingInline: token.padding },
              body: { padding: fullscreen ? 0 : token.padding },
            }}
          >
            {!selectedRoomId ? (
              mobile ? (
                <MobileEmpty description="请选择饲养间查看笼架" />
              ) : visibleRooms.length ? (
                <RoomDirectory rooms={visibleRooms} onChoose={changeRoom} />
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择饲养间查看笼架" />
              )
            ) : roomQuery.isPending ? (
              <CageLoading />
            ) : roomQuery.isError && !data ? (
              <PageState
                title="笼位信息加载失败"
                detail="请重试加载当前饲养间。"
                retry={() => void roomQuery.refetch()}
              />
            ) : (
              <Flex className="cage-room-map-content" vertical gap={12}>
                <div className="cage-room-map-stage">
                  <div className="cage-room-map-base">
                    <RoomRackMap
                      {...mapData}
                      placements={placements}
                      selectedRackId={(batchMode || selectedTask) && inRack ? selectedRack?.id : undefined}
                      onSelect={(id, trigger) => {
                        expandRoomMap();
                        showRackDetails(id, trigger);
                      }}
                      onBackgroundClick={mobile && !fullscreen && racks.length ? expandRoomMap : undefined}
                      onSelectSlot={selectRoomMapSlot}
                      selectedSlotIds={batchMode ? selectedSlotIdSet : new Set(selectedSlotId ? [selectedSlotId] : [])}
                      slotMove={{ enabled: movableSlots, targetId: drag.targetId }}
                      onOverview={(id) => navigateRoomMap(0, id ? { rackId: id, focus: true } : undefined)}
                      onZoomGesture={(direction, pointer) => {
                        const level =
                          direction === 0 ? 0 : Math.max(0, Math.min(detailZoomLevel, zoomLevel + direction));
                        if (level !== zoomLevel) navigateRoomMap(level, undefined, pointer);
                      }}
                      zoom={zoomLevels[zoomLevel]}
                      regionRef={roomMap}
                      controls={
                        <Flex className="cage-room-zoom" align="center" gap={4} role="group" aria-label="房间图缩放">
                          <Tooltip title="缩小房间图">
                            <Button
                              aria-label="缩小房间图"
                              icon={<ZoomOutOutlined aria-hidden />}
                              disabled={zoomLevel === 0}
                              onClick={() => navigateRoomMap(zoomLevel - 1)}
                            />
                          </Tooltip>
                          {!fullscreen ? (
                            <Button
                              className="cage-room-zoom-level"
                              type="text"
                              aria-label="恢复房间图比例"
                              onClick={() => navigateRoomMap(0)}
                            >
                              {zoomLevels[zoomLevel] * 100}%
                            </Button>
                          ) : null}
                          <Tooltip title="放大房间图">
                            <Button
                              aria-label="放大房间图"
                              icon={<ZoomInOutlined aria-hidden />}
                              disabled={zoomLevel === detailZoomLevel}
                              onClick={() => navigateRoomMap(zoomLevel + 1)}
                            />
                          </Tooltip>
                          {fullscreen ? (
                            <Button
                              aria-label="退出全屏"
                              icon={<CompressOutlined aria-hidden />}
                              onClick={closeFullscreen}
                              ref={closeMapButton}
                            />
                          ) : mobile ? (
                            <Tooltip title="全屏查看笼位图">
                              <Button
                                aria-label="全屏查看笼位图"
                                icon={<ExpandOutlined aria-hidden />}
                                onClick={expandRoomMap}
                                ref={expandMapButton}
                              />
                            </Tooltip>
                          ) : null}
                        </Flex>
                      }
                    />
                  </div>
                  {selectedRack && rackDetailsOpen ? (
                    <RoomRackDetails
                      key={selectedRack.id}
                      rack={selectedRack}
                      roomName={selectedRoom?.name || ""}
                      roomSpecies={selectedRoom?.defaultSpecies || ""}
                      slots={slots}
                      occupancyBySlot={occupancyBySlot}
                      occupancyStrains={data?.occupancyStrains}
                      projectColors={projectColors}
                      today={today}
                      selectedSlotId={selectedSlotId}
                      selectedSlotIds={selectedSlotIds}
                      movableSlots={movableSlots}
                      moveTargetId={drag.targetId}
                      onSelect={selectSlot}
                      onClose={closeRackDetails}
                    />
                  ) : null}
                </div>
                {!fullscreen && racks.length ? <RoomRackLegend /> : null}
              </Flex>
            )}
          </Card>
        </Flex>
      </div>
      <ModalPresence>
        {move ? (
          <MoveOccupancyDialog
            key={`move-${move.source.occupancyId}`}
            source={move.source}
            initialTargetId={move.initialTargetId}
            destinations={moveDestinations}
            sourceCurrent={Boolean(
              moveSource &&
              moveSource.occupancyId === move.source.occupancyId &&
              moveSource.expectedUpdatedAt === move.source.expectedUpdatedAt,
            )}
            refreshing={roomQuery.isFetching}
            refreshFailed={roomQuery.isError}
            onRefresh={() => roomQuery.refetch()}
            onClose={() => setMoveIntent(null)}
          />
        ) : selectedSlot && selectedRack && !selectedTaskId ? (
          <SlotEditor
            key={selectedSlot.id}
            slot={selectedSlot}
            rack={selectedRack}
            roomName={selectedRoom?.name || ""}
            roomSpecies={selectedRoom?.defaultSpecies || ""}
            occupancy={selectedOccupancy}
            strain={selectedOccupancy ? data?.occupancyStrains?.[selectedOccupancy.id] : undefined}
            intakeDetails={selectedOccupancy ? data?.occupancyIntakeDetails?.[selectedOccupancy.id] : undefined}
            roomId={selectedRoomId}
            onClose={() => setSelectedSlotId("")}
            onMove={
              selectedMoveSource
                ? () => {
                    setSelectedSlotId("");
                    setMoveIntent({ source: selectedMoveSource });
                  }
                : undefined
            }
            beginOperation={scopeOperations.begin}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {batchEditorOpen && selectedRack ? (
          <BatchSlotEditor
            key={selectedRack.id}
            slots={selectedSlots}
            rack={selectedRack}
            roomName={selectedRoom?.name || ""}
            roomSpecies={selectedRoom?.defaultSpecies || ""}
            occupancies={occupancies}
            roomId={selectedRoomId}
            onClose={() => {
              scopeOperations.invalidate();
              setBatchEditorOpen(false);
            }}
            beginOperation={scopeOperations.begin}
            onDone={(message) => {
              feedback.success(message);
              setBatchEditorOpen(false);
              setSelectedSlotIds([]);
            }}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {tasksOpen ? (
          <PlacementDrawer
            key={selectedRoomId}
            tasks={tasks}
            selectedTaskId={locatedTaskId || selectedTaskId}
            roomId={selectedRoomId}
            onSelect={(task) => {
              clearSelection();
              setBatchMode(false);
              setRackId("");
              setRackDetailsOpen(false);
              setSelectedTaskId(task.id);
              setTasksOpen(false);
            }}
            onClose={() => setTasksOpen(false)}
          />
        ) : null}
      </ModalPresence>
    </section>
  );
}
