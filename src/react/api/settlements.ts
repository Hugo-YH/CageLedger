import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  BillingStatementResponse,
  SettlementCandidateListParams,
  SettlementCandidateListResponse,
} from "../../contracts/billing";
import type {
  GenerateBillingStatementPayload,
  InitiateSettlementPayload,
  ReviewedServiceSettlement,
  SettlementExportTarget,
  SettlementNoticePreview,
  SettlementTarget,
} from "../../contracts/settlements";
import type { TechnicalServicePreview } from "../../contracts/technicalServices";
import { requestDownload, requestJson } from "./client";
import { queryKeys } from "./queryKeys";
import { otherColumnFilters } from "./filterOptions";
import { individualPeople } from "./personNames";
import { invalidateWorkflowQueries } from "./workflows";

export type { GenerateBillingStatementPayload } from "../../contracts/settlements";

type ServiceTarget = SettlementTarget & { sourceType: "pi_merged_technical_service" };

export function previewSettlement(target: ServiceTarget, signal?: AbortSignal): Promise<TechnicalServicePreview>;
export function previewSettlement(target: SettlementTarget, signal?: AbortSignal): Promise<BillingStatementResponse>;
export function previewSettlement({ pi, month, sourceType }: SettlementTarget, signal?: AbortSignal) {
  if (sourceType === "pi_merged_technical_service")
    return requestJson<TechnicalServicePreview>("/api/technical-services/settlements/preview", {
      method: "POST",
      body: JSON.stringify({ pi, month }),
      ...(signal ? { signal } : {}),
    });
  return feedingSettlement({ pi, month, sourceType }, false, signal);
}

export function previewSettlementNotice({ pi, month, sourceType }: SettlementTarget, signal?: AbortSignal) {
  const service = sourceType === "pi_merged_technical_service";
  return requestJson<SettlementNoticePreview>(
    service ? "/api/technical-services/settlements/preview" : "/api/billing-statements/generate-by-pi",
    {
      method: "POST",
      body: JSON.stringify(
        service
          ? { pi, month, view: "notice" }
          : { pi, month, sourceType, status: "draft", persist: false, initiate: false, view: "notice" },
      ),
      ...(signal ? { signal } : {}),
    },
  );
}

export function usePreviewSettlementNotice() {
  return useMutation({
    mutationFn: ({ signal, ...target }: SettlementTarget & { signal?: AbortSignal }) =>
      previewSettlementNotice(target, signal),
  });
}

export function initiateSettlement(target: ServiceTarget & InitiateSettlementPayload): Promise<TechnicalServicePreview>;
export function initiateSettlement(target: InitiateSettlementPayload): Promise<BillingStatementResponse>;
export async function initiateSettlement({ pi, month, sourceType, sourceVersions }: InitiateSettlementPayload) {
  if (sourceType !== "pi_merged_technical_service")
    return feedingSettlement({ pi, month, sourceType, sourceVersions }, true);
  // Obtain versions only when the caller has not already reviewed a preview.
  const versions = sourceVersions ?? (await previewSettlementNotice({ pi, month, sourceType })).sourceVersions;
  return initiateReviewedServiceSettlement({ pi, month, sourceVersions: versions });
}

/** The original service mutation requires supplied versions, even for legacy callers. */
export function initiateReviewedServiceSettlement({ pi, month, sourceVersions }: ReviewedServiceSettlement) {
  return requestJson<TechnicalServicePreview>("/api/technical-services/settlements", {
    method: "POST",
    body: JSON.stringify({ pi, month, sourceVersions }),
  });
}

function feedingSettlement(
  { pi, month, sourceType, sourceVersions }: InitiateSettlementPayload,
  persist: boolean,
  signal?: AbortSignal,
) {
  return requestJson<BillingStatementResponse>("/api/billing-statements/generate-by-pi", {
    method: "POST",
    body: JSON.stringify({ pi, month, sourceType, status: "draft", persist, initiate: persist, sourceVersions }),
    ...(signal ? { signal } : {}),
  });
}

export function usePreviewSettlement() {
  return useMutation({
    mutationFn: ({ signal, ...target }: SettlementTarget & { signal?: AbortSignal }) =>
      previewSettlement(target, signal),
  });
}

export function useInitiateSettlement() {
  const client = useQueryClient();
  return useMutation({ mutationFn: initiateSettlement, onSuccess: () => invalidateWorkflowQueries(client) });
}

export function useSettlementActions() {
  const preview = usePreviewSettlement();
  const initiate = useInitiateSettlement();
  return { preview, initiate, isPending: preview.isPending || initiate.isPending };
}

export function exportSettlementXlsx(items: SettlementExportTarget[]) {
  return requestDownload("/api/billing-settlements/xlsx", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
}

export function exportTechnicalServicePdf(month: string, pi: string) {
  return requestDownload("/api/technical-services/settlements/pdf", {
    method: "POST",
    body: JSON.stringify({ month, pi }),
  });
}

/** Keep the original action and hook for integrations still using persist. */
export function generateBillingStatement({ persist = false, ...target }: GenerateBillingStatementPayload) {
  return persist ? initiateSettlement(target) : previewSettlement(target);
}

export function useGenerateBillingStatement() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: generateBillingStatement,
    onSuccess: (_data, variables) => {
      if (variables.persist) return invalidateWorkflowQueries(client);
    },
  });
}

function settlementCandidateSearch(params: SettlementCandidateListParams) {
  const search = new URLSearchParams({
    limit: String(params.limit),
    offset: String(params.offset),
    sortKey: params.sortKey || "month",
    sortDir: params.sortDir || "desc",
  });
  if (params.personFilterMode) search.set("personFilterMode", params.personFilterMode);
  if (params.columnFilters && Object.keys(params.columnFilters).length) {
    search.set("columnFilters", JSON.stringify(params.columnFilters));
  }
  return search;
}

export function fetchSettlementCandidates(params: SettlementCandidateListParams, signal?: AbortSignal) {
  return requestJson<SettlementCandidateListResponse>(
    `/api/settlement-candidates?${settlementCandidateSearch(params).toString()}`,
    { signal },
  );
}

export function downloadSettlementPaperAttachments({ month, pi, documentVersion }: SettlementExportTarget) {
  const query = new URLSearchParams({ month, pi, scope: "statement" });
  if (documentVersion) query.set("documentVersion", documentVersion);
  return requestDownload(`/api/settlement-candidates/paper-attachments?${query}`);
}

export async function fetchAllSettlementCandidates(params: SettlementCandidateListParams, signal?: AbortSignal) {
  params = individualPeople(params);
  const limit = 100;
  const firstPage = await fetchSettlementCandidates({ ...params, limit, offset: 0 }, signal);
  const total = firstPage.page.total;
  const offsets = Array.from(
    { length: Math.ceil(Math.max(total - limit, 0) / limit) },
    (_, index) => (index + 1) * limit,
  );
  const concurrency = 3;
  const pages = [firstPage];

  for (let index = 0; index < offsets.length; index += concurrency) {
    const nextPages = await Promise.all(
      offsets
        .slice(index, index + concurrency)
        .map((offset) => fetchSettlementCandidates({ ...params, limit, offset }, signal)),
    );
    pages.push(...nextPages);
  }

  return pages.flatMap((page) => page.items);
}

/** Compatibility alias used by the settlement candidate list. */
export function listAllSettlementCandidates(params: SettlementCandidateListParams, signal?: AbortSignal) {
  return fetchAllSettlementCandidates(params, signal);
}

export function useSettlementCandidates(inputParams: SettlementCandidateListParams, enabled = true) {
  const params = individualPeople(inputParams);
  return useQuery({
    queryKey: queryKeys.settlementCandidates({ ...params }),
    queryFn: ({ signal }) => fetchSettlementCandidates(params, signal),
    placeholderData: (previous) => previous,
    enabled,
  });
}

export function exportMonthlyBillingSummary(month: string) {
  return requestDownload("/api/billing-monthly-summary/export", {
    method: "POST",
    body: JSON.stringify({ month }),
  });
}

export function useSettlementFilterOptions(params: SettlementCandidateListParams, column: string, enabled: boolean) {
  const filters = otherColumnFilters(params.columnFilters, column);
  const search = new URLSearchParams({
    column,
    columnFilters: JSON.stringify(filters),
    personFilterMode: "individual",
  });
  return useQuery({
    queryKey: [...queryKeys.settlementCandidatesRoot, "filter-options", column, filters, "individual"],
    queryFn: ({ signal }) =>
      requestJson<{ items: Array<{ value: string; label: string; count: number }> }>(
        `/api/settlement-candidates/filter-options?${search}`,
        { signal },
      ),
    enabled,
  });
}
