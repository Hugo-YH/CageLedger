import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type {
  CageRoom,
  PagedResponse,
  QuantitySheet,
  QuantitySheetListItem,
  QuantitySheetListParams,
  QuantitySheetOpeningBalance,
  QuantitySheetWritePayload,
  QuantitySheetWriteResponse,
} from "./contracts";
import { requestDownload, requestJson, requestMultipart } from "./client";
import { useColumnFilterOptions } from "./filterOptions";
import { loadAllPages } from "./pagination";
import { queryKeys } from "./queryKeys";
import { individualPeople } from "./personNames";

export {
  generateBillingStatement,
  useGenerateBillingStatement,
  type GenerateBillingStatementPayload,
} from "./settlements";

function listUrl(params: QuantitySheetListParams, view?: "summary" | "ids") {
  const search = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  if (params.sortKey) search.set("sortKey", params.sortKey);
  if (params.sortDir) search.set("sortDir", params.sortDir);
  if (params.columnFilters && Object.keys(params.columnFilters).length)
    search.set("columnFilters", JSON.stringify(params.columnFilters));
  if (view) search.set("view", view);
  if (params.personFilterMode) search.set("personFilterMode", params.personFilterMode);
  return `/api/quantity-sheets?${search.toString()}`;
}

export function listQuantitySheets(params: QuantitySheetListParams, signal?: AbortSignal) {
  return requestJson<PagedResponse<QuantitySheetListItem>>(listUrl(params), { signal });
}

export function listQuantitySheetSummaries(params: QuantitySheetListParams, signal?: AbortSignal) {
  return requestJson<PagedResponse<QuantitySheetListItem>>(listUrl(params, "summary"), { signal });
}

export function useQuantitySheets(inputParams: QuantitySheetListParams, enabled = true) {
  const params = individualPeople(inputParams);
  return useQuery({
    queryKey: queryKeys.quantitySheets({ ...params }),
    queryFn: ({ signal }) => listQuantitySheetSummaries(params, signal),
    placeholderData: (previous) => previous,
    enabled,
  });
}

export function useQuantitySheetPiHistory(iacuc: string, beforeMonth: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.quantitySheetPiHistory(iacuc.trim().toUpperCase(), beforeMonth),
    queryFn: ({ signal }) =>
      requestJson<{ item: { month: string; pi: string } | null }>(
        `/api/quantity-sheets/pi-history?iacuc=${encodeURIComponent(iacuc.trim().toUpperCase())}&beforeMonth=${encodeURIComponent(beforeMonth)}`,
        { signal },
      ),
    enabled: enabled && Boolean(iacuc.trim()) && Boolean(beforeMonth),
    staleTime: 60 * 1000,
  });
}

export function useQuantitySheetOpeningBalance(month: string, iacucInput: string, roomId: string, enabled: boolean) {
  const normalized = iacucInput.trim().toUpperCase();
  const [iacuc, setIacuc] = useState(normalized);
  useEffect(() => {
    const timer = window.setTimeout(() => setIacuc(normalized), 250);
    return () => window.clearTimeout(timer);
  }, [normalized]);
  const canLoad =
    enabled && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month) && Boolean(iacuc && roomId) && iacuc === normalized;
  const query = useQuery({
    queryKey: queryKeys.quantitySheetOpeningBalance(month, iacuc, roomId),
    queryFn: ({ signal }) =>
      requestJson<{ item: QuantitySheetOpeningBalance | null }>(
        `/api/quantity-sheets/opening-balance?${new URLSearchParams({ month, iacuc, roomId })}`,
        { signal },
      ),
    enabled: canLoad,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  return canLoad && query.isSuccess && query.isFetchedAfterMount ? (query.data.item ?? undefined) : undefined;
}

export function listAllQuantitySheets(params: QuantitySheetListParams, signal?: AbortSignal) {
  params = individualPeople(params);
  return loadAllPages((offset, limit) => listQuantitySheetSummaries({ ...params, offset, limit }, signal));
}

export async function listAllQuantitySheetIds(params: QuantitySheetListParams, signal?: AbortSignal) {
  params = individualPeople(params);
  const items = await loadAllPages((offset, limit) =>
    requestJson<PagedResponse<Pick<QuantitySheetListItem, "id">>>(listUrl({ ...params, offset, limit }, "ids"), {
      signal,
    }),
  );
  return items.map(({ id }) => id);
}

export function useQuantitySheetRooms(enabled = true) {
  return useQuery({
    queryKey: queryKeys.quantitySheetRooms,
    queryFn: ({ signal }) =>
      requestJson<{ items: (CageRoom & { singleHousing: boolean })[] }>("/api/quantity-sheet-rooms", { signal }),
    enabled,
  });
}

export function useQuantityFilterOptions(params: QuantitySheetListParams, column: string, enabled: boolean) {
  return useColumnFilterOptions("quantity-sheets", column, params.columnFilters, enabled);
}

export function useQuantitySheetDetail(id: string) {
  return useQuery({
    queryKey: ["quantity-sheets", "detail", id],
    queryFn: ({ signal }) =>
      requestJson<{ item: QuantitySheet; inferredCages?: Record<string, number> }>(
        `/api/quantity-sheets/${encodeURIComponent(id)}`,
        { signal },
      ),
    enabled: Boolean(id),
  });
}

export function fetchQuantitySheetsForPrint(ids: string[]) {
  return requestJson<{ items: QuantitySheet[] }>("/api/quantity-sheets/print-data", {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
}

export function downloadQuantitySheetPaperAttachment(sheetId: string, expectedUpdatedAt?: string) {
  const query = expectedUpdatedAt === undefined ? "" : `?${new URLSearchParams({ expectedUpdatedAt })}`;
  return requestDownload(`/api/quantity-sheets/${encodeURIComponent(sheetId)}/paper-attachment${query}`);
}

export function useSaveQuantitySheet() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      sheet,
      exists,
      paperFiles = [],
    }: {
      sheet: QuantitySheet;
      exists: boolean;
      paperFiles?: File[];
    }) => {
      const url = exists ? `/api/quantity-sheets/${encodeURIComponent(sheet.id)}` : "/api/quantity-sheets";
      const method = exists ? "PUT" : "POST";
      const body: QuantitySheetWritePayload = {
        sheet,
        expectedUpdatedAt: exists ? sheet.updatedAt : "",
      };
      const payload = JSON.stringify(body);
      if (!paperFiles.length) return requestJson<QuantitySheetWriteResponse>(url, { method, body: payload });

      const form = new FormData();
      form.set("payload", payload);
      paperFiles.forEach((file) => form.append("file", file));
      return requestMultipart<QuantitySheetWriteResponse>(url, form, { method });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["husbandry"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.quantitySheetsRoot });
      void queryClient.invalidateQueries({ queryKey: ["filter-options", "quantity-sheets"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot });
      void queryClient.invalidateQueries({ queryKey: ["billing-workflows", "detail"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot });
    },
  });
}

export function useDeleteQuantitySheet() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      requestJson<{ auditLogs?: Record<string, unknown>[] }>(`/api/quantity-sheets/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["husbandry"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.quantitySheetsRoot });
      void queryClient.invalidateQueries({ queryKey: ["filter-options", "quantity-sheets"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot });
      void queryClient.invalidateQueries({ queryKey: ["billing-workflows", "detail"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot });
    },
  });
}
