import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  IntakeBatch,
  IntakeBatchListItem,
  IntakeAiParseResponse,
  IntakeRecognitionImageInput,
  IntakeDuplicateDetails,
  IntakeListParams,
  IntakeSaveRequest,
  IntakeSummaryExportParams,
  IntakeWriteResponse,
  PagedResponse,
} from "./contracts";
import type { IntakeRecognitionMergePreview } from "../../contracts/intake";
import type { IntakePrintBatch, IntakeReviewPreview, IntakeReviewResolutions } from "../../contracts/intake";
import { ApiError, requestDownload, requestJson } from "./client";
import { useColumnFilterOptions } from "./filterOptions";
import { loadAllPages } from "./pagination";
import { queryKeys } from "./queryKeys";
import { individualPeople } from "./personNames";
import { withIntakeImageRefs } from "./intakeImageUploads";
import { intakeFlowHeaders, type IntakeFlow } from "./intakeFlow";

function intakeListUrl(params: IntakeListParams, summary = false) {
  const search = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  if (params.sortKey) search.set("sortKey", params.sortKey);
  if (summary) search.set("view", "summary");
  if (params.status) search.set("status", params.status);
  if (params.personFilterMode) search.set("personFilterMode", params.personFilterMode);
  if (params.sortDir) search.set("sortDir", params.sortDir);
  if (params.columnFilters && Object.keys(params.columnFilters).length) {
    search.set("columnFilters", JSON.stringify(params.columnFilters));
  }
  return `/api/intake-batches?${search.toString()}`;
}

export function listIntakeBatches(params: IntakeListParams, signal?: AbortSignal) {
  return requestJson<PagedResponse<IntakeBatch>>(intakeListUrl(params), { signal });
}

export function useExportIntakeSummary() {
  return useMutation({
    mutationFn: (params: IntakeSummaryExportParams) =>
      requestDownload(`/api/intake-batches/summary.docx?${new URLSearchParams({ ...params }).toString()}`),
  });
}

export function useIntakeBatches(inputParams: IntakeListParams, enabled = true) {
  const params = individualPeople(inputParams);
  return useQuery({
    queryKey: queryKeys.intake({ ...params }),
    queryFn: ({ signal }) => listIntakeBatchSummaries(params, signal),
    placeholderData: (previous) => previous,
    enabled,
  });
}

export function listIntakeBatchSummaries(params: IntakeListParams, signal?: AbortSignal) {
  return requestJson<PagedResponse<IntakeBatchListItem>>(intakeListUrl(params, true), { signal });
}

export function listAllIntakeBatchSummaries(params: IntakeListParams, signal?: AbortSignal) {
  params = individualPeople(params);
  return loadAllPages((offset, limit) => listIntakeBatchSummaries({ ...params, offset, limit }, signal));
}

export function useIntakeBatchDetail(id: string) {
  return useQuery({
    queryKey: [...queryKeys.intakeRoot, "detail", id],
    queryFn: ({ signal }) =>
      requestJson<{ item: IntakeBatch }>(`/api/intake-batches/${encodeURIComponent(id)}`, { signal }),
    enabled: Boolean(id),
    staleTime: 0,
  });
}

export async function fetchIntakeBatchesForPrint(items: IntakeBatchListItem[], signal?: AbortSignal) {
  const result: IntakePrintBatch[] = [];
  for (let offset = 0; offset < items.length; offset += 200) {
    signal?.throwIfAborted();
    const part = items.slice(offset, offset + 200);
    const response = await requestJson<{ items: IntakePrintBatch[] }>("/api/intake-batches/print-data", {
      method: "POST",
      ...(signal ? { signal } : {}),
      body: JSON.stringify({
        ids: part.map((item) => item.id),
        expectedVersions: Object.fromEntries(part.map((item) => [item.id, String(item.updatedAt || "")])),
      }),
    });
    signal?.throwIfAborted();
    result.push(...response.items);
  }
  return result;
}

export function listAllIntakeBatches(params: IntakeListParams, signal?: AbortSignal) {
  return loadAllPages((offset, limit) => listIntakeBatches({ ...params, offset, limit }, signal));
}

export function useIntakeFilterOptions(params: IntakeListParams, column: string, enabled: boolean) {
  return useColumnFilterOptions("intake-batches", column, params.columnFilters, enabled, params.status);
}

export function saveIntakeBatch({
  item,
  exists,
  checkDuplicates,
  duplicateConfirmation,
  recognitionImages,
  recognitionMerge,
  reviewVersion,
}: IntakeSaveRequest) {
  return withIntakeImageRefs(recognitionImages, (recognitionImageRefs) =>
    requestJson<IntakeWriteResponse>(
      exists ? `/api/intake-batches/${encodeURIComponent(item.id)}` : "/api/intake-batches",
      {
        method: exists ? "PUT" : "POST",
        body: JSON.stringify({
          item,
          ...(recognitionImageRefs.length ? { recognitionImageRefs } : {}),
          ...(recognitionMerge ? { recognitionMerge } : {}),
          expectedUpdatedAt: exists ? item.updatedAt : "",
          ...(checkDuplicates ? { checkDuplicates: true } : {}),
          ...(reviewVersion ? { reviewVersion } : {}),
          ...(duplicateConfirmation ? { duplicateConfirmation } : {}),
        }),
      },
    ),
  );
}

export function previewIntakeRecognitionMerge(item: Partial<IntakeBatch>, excludeId?: string, signal?: AbortSignal) {
  return requestJson<IntakeRecognitionMergePreview>("/api/intake-batches/recognition-preview", {
    method: "POST",
    signal,
    body: JSON.stringify({ item, ...(excludeId ? { excludeId } : {}) }),
  });
}

export function previewIntakeReview(
  item: Partial<IntakeBatch>,
  excludeId?: string,
  images: IntakeRecognitionImageInput[] = [],
  signal?: AbortSignal,
  resolutions?: IntakeReviewResolutions,
  flow?: IntakeFlow,
) {
  return withIntakeImageRefs(
    images,
    (recognitionImageRefs) =>
      requestJson<IntakeReviewPreview>("/api/intake-batches/recognition-preview", {
        method: "POST",
        signal,
        headers: intakeFlowHeaders(flow),
        body: JSON.stringify({
          reviewVersion: 2,
          item,
          ...(excludeId ? { excludeId } : {}),
          ...(recognitionImageRefs.length ? { recognitionImageRefs } : {}),
          ...(resolutions && Object.keys(resolutions).length ? { resolutions } : {}),
        }),
      }),
    signal,
    flow,
  );
}

function isIntakeDuplicateDetails(value: unknown): value is IntakeDuplicateDetails {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const details = value as Record<string, unknown>;
  return (
    Array.isArray(details.items) &&
    typeof details.total === "number" &&
    typeof details.confirmationToken === "string" &&
    Boolean(details.confirmationToken)
  );
}

export function intakeDuplicateDetails(error: unknown): IntakeDuplicateDetails | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "INTAKE_DUPLICATE_CONFIRMATION_REQUIRED") {
    return null;
  }
  return isIntakeDuplicateDetails(error.details) ? error.details : null;
}

export function useSaveIntakeBatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveIntakeBatch,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
        queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quarantine }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
        queryClient.invalidateQueries({ queryKey: ["audit-events"] }),
      ]),
  });
}

export function useDeleteIntakeBatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      requestJson<IntakeWriteResponse>(`/api/intake-batches/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
        queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quarantine }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
      ]),
  });
}

export function useConfirmIntakeBatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, actualReceiptDate, cardCount }: { id: string; actualReceiptDate: string; cardCount: number }) =>
      requestJson<IntakeWriteResponse>(`/api/intake-batches/${encodeURIComponent(id)}/confirm-receipt`, {
        method: "POST",
        body: JSON.stringify({ actualReceiptDate, cardCount }),
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
        queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quarantine }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
      ]),
  });
}

export function useMarkIntakeBatchesPrinted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: { ids: string[]; expectedVersions: Record<string, string> }) =>
      requestJson<{ items: IntakeBatch[] }>("/api/intake-batches/mark-printed", {
        method: "POST",
        body: JSON.stringify(request),
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
        queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quarantine }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
      ]),
  });
}

export function useConfirmIntakeBatchesReceipt() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: {
      ids: string[];
      actualReceiptDates: Record<string, string>;
      arrivals?: Record<string, { actualQuantity: number }>;
      expectedVersions: Record<string, string>;
    }) =>
      requestJson<{ batches: IntakeBatch[] }>("/api/intake-batches/confirm-receipt", {
        method: "POST",
        body: JSON.stringify(request),
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
        queryClient.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quarantine }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
      ]),
  });
}

export function useRevertIntakeBatchStatus() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: ({
      action,
      items,
    }: {
      action: "receipt" | "print";
      items: readonly Pick<IntakeBatch, "id" | "updatedAt">[];
    }) =>
      requestJson<{ items: IntakeBatch[] }>("/api/intake-batches/revert-status", {
        method: "POST",
        body: JSON.stringify({
          action,
          ids: items.map((item) => item.id),
          expectedVersions: Object.fromEntries(items.map((item) => [item.id, item.updatedAt])),
        }),
      }),
    onSuccess: (_result, { action }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.intakeRoot }),
        client.invalidateQueries({ queryKey: ["filter-options", "intake-batches"] }),
        client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot }),
        client.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
        ...(action === "receipt"
          ? [
              client.invalidateQueries({ queryKey: queryKeys.receptionRoot }),
              client.invalidateQueries({ queryKey: queryKeys.quarantine }),
              client.invalidateQueries({ queryKey: queryKeys.infrastructureRoomsRoot }),
            ]
          : []),
      ]),
  });
}

export async function aiParseIntakeMessage(
  rawMessage: string,
  roomNames: string[],
  images?: IntakeRecognitionImageInput[],
  signal?: AbortSignal,
  flow?: IntakeFlow,
) {
  return withIntakeImageRefs(
    images,
    (imageRefs) =>
      requestJson<IntakeAiParseResponse>("/api/intake/ai-parse", {
        method: "POST",
        signal,
        headers: intakeFlowHeaders(flow),
        body: JSON.stringify({ rawMessage, roomNames, ...(imageRefs.length ? { imageRefs } : {}) }),
      }),
    signal,
    flow,
  );
}

export function standardizeIntakeStrain(strain: string) {
  return requestJson<{ item: string }>("/api/intake/standardize-strain", {
    method: "POST",
    body: JSON.stringify({ strain }),
  });
}
