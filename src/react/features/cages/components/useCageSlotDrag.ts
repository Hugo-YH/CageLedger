import { type DragEvent, useLayoutEffect, useRef, useState } from "react";

import type { OccupancyMoveSource } from "./MoveOccupancyDialog";

function slotButtonAt(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>("button[data-cage-slot-id]") : null;
}

export function useCageSlotDrag({
  enabled,
  roomId,
  sourceForSlot,
  canDropAt,
  onDrop,
}: {
  enabled: boolean;
  roomId: string;
  sourceForSlot: (slotId: string) => OccupancyMoveSource | undefined;
  canDropAt: (slotId: string) => boolean;
  onDrop: (source: OccupancyMoveSource, targetId: string) => void;
}) {
  const origin = useRef<{ source: OccupancyMoveSource; button: HTMLButtonElement } | null>(null);
  const [targetId, setTargetId] = useState<string>();

  function clear() {
    origin.current = null;
    setTargetId(undefined);
  }

  useLayoutEffect(() => {
    origin.current = null;
    setTargetId(undefined);
  }, [roomId, enabled]);

  function eligibleTarget(event: DragEvent<HTMLElement>) {
    const target = slotButtonAt(event.target)?.dataset.cageSlotId;
    const source = origin.current?.source;
    return enabled && source?.roomId === roomId && target && source.fromSlotId !== target && canDropAt(target)
      ? target
      : undefined;
  }

  return {
    targetId,
    events: {
      onDragStart(event: DragEvent<HTMLElement>) {
        const button = slotButtonAt(event.target);
        const slotId = button?.dataset.cageSlotId;
        if (!enabled || !button || !slotId) return;
        const source = sourceForSlot(slotId);
        if (!source) {
          event.preventDefault();
          return;
        }
        origin.current = { source, button };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-cageledger-occupancy-move", "move");
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!origin.current) return;
        const target = eligibleTarget(event);
        setTargetId(target);
        if (target) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (origin.current && slotButtonAt(event.target) !== slotButtonAt(event.relatedTarget)) setTargetId(undefined);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        const active = origin.current;
        if (!active) return;
        const target = eligibleTarget(event);
        event.preventDefault();
        clear();
        if (target) {
          active.button.focus({ preventScroll: true });
          onDrop(active.source, target);
        }
      },
      onDragEnd: clear,
    },
  };
}
