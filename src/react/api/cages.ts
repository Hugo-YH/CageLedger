import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type { CageSlot, Occupancy, OccupancyWriteResponse, PlacementWriteResponse, RoomWorkspace } from "./contracts";
import { requestJson } from "./client";
import { queryKeys } from "./queryKeys";

export function useCageStrains(species: string, text: string | null) {
  const [debounced, setDebounced] = useState(text);
  useEffect(() => {
    if (!text) return;
    const timer = window.setTimeout(() => setDebounced(text), 250);
    return () => window.clearTimeout(timer);
  }, [text]);
  // Release the previous query while the next input is debouncing, including on blur.
  const query = text === "" || text === debounced ? text : null;
  const enabled = Boolean(species) && query !== null;
  const response = useQuery({
    queryKey: queryKeys.cageStrains(species, query),
    queryFn: ({ signal }) =>
      requestJson<{ item: string; items: string[] }>(
        `/api/cage-strains?${new URLSearchParams({ species, q: query ?? "" })}`,
        { signal },
      ),
    enabled,
    staleTime: 5 * 60_000,
  });
  return enabled ? response.data : undefined;
}

async function refreshCageRoom(client: QueryClient, roomId: string, changedSlots: CageSlot[] = []) {
  const rackIds = new Set(changedSlots.map((slot) => slot.rackId));
  for (const [key, data] of client.getQueriesData<RoomWorkspace>({ queryKey: queryKeys.infrastructureRoomsRoot })) {
    if (key[3] === roomId) for (const rack of data?.racks || []) rackIds.add(rack.id);
  }
  await Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.cageRoom(roomId) }),
    client.invalidateQueries({
      queryKey: queryKeys.infrastructureRoomsRoot,
      predicate: (query) => query.queryKey[3] === roomId,
    }),
    client.invalidateQueries({
      queryKey: queryKeys.infrastructureRackSlotsRoot,
      predicate: (query) => rackIds.has(String(query.queryKey[3])),
    }),
  ]);
}

export function useRefreshCageRoom(roomId: string) {
  const client = useQueryClient();
  return () => refreshCageRoom(client, roomId);
}

export function useSaveOccupancy(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ item, exists }: { item: Occupancy; exists: boolean; deferInvalidate?: boolean }) =>
      requestJson<OccupancyWriteResponse>(
        exists ? `/api/occupancies/${encodeURIComponent(item.id)}` : "/api/occupancies",
        {
          method: exists ? "PUT" : "POST",
          body: JSON.stringify({ item, expectedUpdatedAt: exists ? item.updatedAt : "" }),
        },
      ),
    onSuccess: (response, variables) =>
      variables.deferInvalidate ? undefined : refreshCageRoom(queryClient, roomId, response.affectedSlots),
  });
}

export function useMoveOccupancy(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; fromSlotId: string; toSlotId: string; expectedUpdatedAt: string }) =>
      requestJson<OccupancyWriteResponse>(`/api/occupancies/${encodeURIComponent(id)}/move`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: (result) => refreshCageRoom(queryClient, roomId, result.affectedSlots),
  });
}

export function useReservePlacement(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, slotId }: { taskId: string; slotId: string }) =>
      requestJson<PlacementWriteResponse>(`/api/placement-tasks/${encodeURIComponent(taskId)}/reserve`, {
        method: "POST",
        body: JSON.stringify({ slotId }),
      }),
    onSuccess: (response) => refreshCageRoom(queryClient, roomId, response.affectedSlots),
  });
}

export function useMoveInPlacement(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, actualMoveInDate }: { taskId: string; actualMoveInDate: string }) =>
      requestJson<PlacementWriteResponse>(`/api/placement-tasks/${encodeURIComponent(taskId)}/move-in`, {
        method: "POST",
        body: JSON.stringify({ actualMoveInDate }),
      }),
    onSuccess: (response) => refreshCageRoom(queryClient, roomId, response.affectedSlots),
  });
}
