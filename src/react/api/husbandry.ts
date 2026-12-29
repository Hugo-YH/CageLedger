import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BalanceReview,
  MonthlyCages,
  RoomMonthlyExport,
  IsolationEvent,
  PurchaseCandidate,
  CageMonthFilters,
} from "../../contracts/husbandry";
import type { QuantitySheet } from "./contracts";
import { requestJson, requestDownload } from "./client";

const post = (data: unknown, signal?: AbortSignal) => ({ method: "POST", body: JSON.stringify(data), signal });

export function usePurchaseCandidates(
  params: { month: string; roomId: string; iacuc: string; sheetId: string },
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["husbandry", "purchases", params],
    queryFn: ({ signal }) =>
      requestJson<{ today: string; items: PurchaseCandidate[] }>(
        `/api/husbandry/purchases?${new URLSearchParams(params)}`,
        { signal },
      ),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
export function useBalanceReview(sheet: QuantitySheet) {
  return useQuery({
    queryKey: ["husbandry", "check", sheet],
    queryFn: ({ signal }) => requestJson<BalanceReview>("/api/husbandry/check", post({ sheet }, signal)),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
const reportBody = (filters: CageMonthFilters) => ({ ...filters, view: "monthlyCages" });
export function useMonthlyCages(filters: CageMonthFilters) {
  return useQuery({
    queryKey: ["husbandry", "monthlyCages", filters.period, filters.facilities, filters.roomIds],
    queryFn: ({ signal }) => requestJson<MonthlyCages>("/api/husbandry/report", post(reportBody(filters), signal)),
    // Keep the month's room choices usable while a multi-select request is in flight.
    placeholderData: (previous) => (previous?.period === filters.period ? previous : undefined),
    staleTime: 0,
    retry: false,
  });
}
export function exportMonthlyCages(filters: CageMonthFilters, version: string, options?: RoomMonthlyExport) {
  return requestDownload("/api/husbandry/export", post({ ...reportBody(filters), version, ...options }));
}
export function useReviewIsolation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (event: IsolationEvent) => requestJson<{ id: string }>("/api/husbandry/isolation", post(event)),
    onSuccess: () => client.invalidateQueries({ queryKey: ["husbandry"] }),
  });
}
