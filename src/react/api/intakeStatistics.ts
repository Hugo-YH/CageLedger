import { useQuery } from "@tanstack/react-query";

import type { IntakeBatchListItem, IntakeStatisticsBatch } from "../../contracts/intake";
import { requestJson } from "./client";
import { queryKeys } from "./queryKeys";

type SelectedBatch = Pick<IntakeBatchListItem, "id" | "updatedAt">;

export async function fetchIntakeStatistics(items: SelectedBatch[], signal?: AbortSignal) {
  const response = await requestJson<{ items: IntakeStatisticsBatch[] }>("/api/intake-batches/statistics-data", {
    method: "POST",
    signal,
    body: JSON.stringify({
      ids: items.map(({ id }) => id),
      expectedVersions: Object.fromEntries(items.map(({ id, updatedAt }) => [id, String(updatedAt || "")])),
    }),
  });
  if (response.items.length !== items.length || response.items.some(({ id }, index) => id !== items[index].id)) {
    throw new Error("未能获取全部所选批次，请重试");
  }
  return response.items;
}

export function useIntakeStatistics(items: SelectedBatch[]) {
  return useQuery({
    queryKey: queryKeys.intakeStatistics(items.map(({ id, updatedAt }) => [id, String(updatedAt || "")])),
    queryFn: ({ signal }) => fetchIntakeStatistics(items, signal),
    enabled: items.length > 0,
    staleTime: 0,
    retry: false,
  });
}
