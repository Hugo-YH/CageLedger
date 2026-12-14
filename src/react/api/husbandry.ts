import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BalanceReview,
  HusbandryReport,
  IsolationEvent,
  PurchaseCandidate,
  ReportFilters,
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
export function useHusbandryReport(filters: ReportFilters, section: string, page: number) {
  return useQuery({
    queryKey: ["husbandry", "report", filters, section, page],
    queryFn: ({ signal }) =>
      requestJson<HusbandryReport>("/api/husbandry/report", post({ ...filters, section, page }, signal)),
    staleTime: 0,
    retry: false,
  });
}
export function exportHusbandry(filters: ReportFilters, version: string) {
  return requestDownload("/api/husbandry/export", post({ ...filters, version }));
}
export function useReviewIsolation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (event: IsolationEvent) => requestJson<{ id: string }>("/api/husbandry/isolation", post(event)),
    onSuccess: () => client.invalidateQueries({ queryKey: ["husbandry"] }),
  });
}
