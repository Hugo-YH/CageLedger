import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { PagedResponse, ReimbursementDetailResponse, ReimbursementRecord, ReimbursementStatus } from "./contracts";
import type { QuantitySheetPaperAttachment } from "../../contracts/quantity";
import { requestDownload, requestJson, requestMultipart } from "./client";
import { queryKeys } from "./queryKeys";
import { individualPeople } from "./personNames";

export interface ReimbursementListParams {
  limit: number;
  offset: number;
  status?: ReimbursementStatus | "all";
  month?: string;
  pi?: string;
  onlyUnpaid?: boolean;
}

export interface BillingWorkflowAttachment {
  id: string;
  workflowId: string;
  kind: "settlement" | "reimbursement";
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BillingWorkflowEvent {
  id: string;
  workflowId: string;
  versionId: string;
  eventType: string;
  fromStatus: string;
  toStatus: string;
  at: string;
  actor: { id: string; username: string; displayName: string };
  note: string;
  signedStatementNote?: string;
  reimbursementFormNote?: string;
}

export interface BillingWorkflow {
  id: string;
  businessKey: string;
  iacuc: string;
  iacucs: string[];
  month: string;
  sourceType: string;
  workflowStatus: string;
  canWithdraw?: boolean;
  unlockStatus?: "statement_sent" | "statement_archived";
  currentVersionNo?: number;
  pi: string;
  project: string;
  owner: string;
  funding: string;
  manager: string;
  totalAmount: number;
  reimbursementRequired?: boolean;
  totalCageDays: number;
  generatedAt: string;
  sentAt: string;
  sentBy?: { id: string; username: string; displayName: string };
  sheetUpdatedAt?: string;
  signedReturnedAt: string;
  registeredAt: string;
  archivedAt: string;
  lockedFromStatus?: string;
  statementReturnStatus?: "returned" | "pending" | "unrecorded";
  reimbursementReturnStatus?: "returned" | "pending" | "unrecorded" | "not_required";
  signedStatementReturned?: boolean;
  signedStatementNote?: string;
  reimbursementFormReturned?: boolean;
  reimbursementFormNote?: string;
  reimbursementFormNos?: string[];
  reimbursementForms?: Array<{ formNo: string; amount: number; fundingBookNo?: string }>;
  receivedAmount?: number;
  attachments?: BillingWorkflowAttachment[];
  registeredBy?: { id: string; username: string; displayName: string };
  reimbursementRecordedAt?: string;
  reimbursementRecordedBy?: { id: string; username: string; displayName: string };
  latestEventAt: string;
}

export interface WorkflowFundingBookOption {
  value: string;
  label: string;
  source: "fundCode" | "funding";
  iacucs: string[];
}

export interface WorkflowFundingBookOptionsResponse {
  items: WorkflowFundingBookOption[];
  iacucs: string[];
  piFundingBookNos: string[];
  piFundingBookOptions: WorkflowFundingBookOption[];
}

export interface WorkflowListParams {
  sourceType?: string;
  limit: number;
  offset: number;
  status?: string;
  month?: string;
  sortKey?: string;
  sortDir?: "asc" | "desc";
  columnFilters?: Record<string, string[]>;
  personFilterMode?: "individual";
}

function listUrl(params: ReimbursementListParams) {
  const query = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  if (params.status && params.status !== "all") query.set("status", params.status);
  if (params.month) query.set("month", params.month);
  if (params.pi) query.set("pi", params.pi);
  if (params.onlyUnpaid) query.set("onlyUnpaid", "true");
  return `/api/reimbursement-records?${query.toString()}`;
}

export function useReimbursements(params: ReimbursementListParams) {
  return useQuery({
    queryKey: queryKeys.reimbursements({ ...params }),
    queryFn: ({ signal }) => requestJson<PagedResponse<ReimbursementRecord>>(listUrl(params), { signal }),
  });
}

export function useReimbursement(id: string) {
  return useQuery({
    queryKey: queryKeys.reimbursement(id),
    queryFn: ({ signal }) =>
      requestJson<ReimbursementDetailResponse>(`/api/reimbursement-records/${encodeURIComponent(id)}`, { signal }),
    enabled: Boolean(id),
  });
}

export function useUpdateReimbursement() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
      expectedUpdatedAt,
    }: {
      id: string;
      patch: Partial<ReimbursementRecord>;
      expectedUpdatedAt: string;
    }) =>
      requestJson<ReimbursementDetailResponse>(`/api/reimbursement-records/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ ...patch, expectedUpdatedAt }),
      }),
    onSuccess: (data) => {
      client.setQueryData(queryKeys.reimbursement(data.item.id), data);
      void client.invalidateQueries({ queryKey: queryKeys.reimbursementRoot });
    },
  });
}

export function useDeleteReimbursement() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      requestJson<{ ok: true }>(`/api/reimbursement-records/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.reimbursementRoot });
      void client.invalidateQueries({ queryKey: ["billing-workflows"] });
      void client.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot });
    },
  });
}

export interface WorkflowAdvancePayload {
  workflowId: string;
  toStatus: string;
  note?: string;
  registration?: {
    requireReturnAttachments?: boolean;
    reimbursementForms?: Array<{ formNo: string; amount: number; fundingBookNo?: string }>;
    signedStatementReturned?: boolean;
    signedStatementNote?: string;
    reimbursementFormReturned?: boolean;
    reimbursementFormNote?: string;
  };
}

export function advanceWorkflow(payload: WorkflowAdvancePayload) {
  return requestJson<Record<string, unknown>>("/api/billing-workflows/advance", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function invalidateWorkflowQueries(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.quantitySheetsRoot }),
    client.invalidateQueries({ queryKey: queryKeys.reimbursementRoot }),
    client.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot }),
    client.invalidateQueries({ queryKey: queryKeys.workflowsRoot }),
    client.invalidateQueries({ queryKey: ["filter-options", "billing-workflows"] }),
    client.invalidateQueries({ queryKey: ["technical-services"] }),
    client.invalidateQueries({ queryKey: queryKeys.reimbursementLedgerRoot }),
    client.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
  ]);
}

export function useAdvanceWorkflow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: advanceWorkflow,
    onSuccess: () => invalidateWorkflowQueries(client),
  });
}

export function useBillingWorkflows(inputParams: WorkflowListParams, enabled = true) {
  const params = individualPeople(inputParams);
  return useQuery<PagedResponse<BillingWorkflow>>({
    queryKey: queryKeys.workflows({ ...params }),
    enabled,
    placeholderData: (previous) => previous,
    queryFn: ({ signal }) =>
      requestJson<PagedResponse<BillingWorkflow>>(
        `/api/billing-workflows?${billingWorkflowSearch(params).toString()}`,
        { signal },
      ),
  });
}

export function useWorkflowFundingBookOptions(workflowId: string, enabled = true) {
  const client = useQueryClient();
  const result = useQuery({
    queryKey: queryKeys.workflowFundingBookOptions(workflowId),
    queryFn: ({ signal }) =>
      requestJson<WorkflowFundingBookOptionsResponse>(
        `/api/billing-workflows/${encodeURIComponent(workflowId)}/funding-options`,
        { signal },
      ),
    enabled: Boolean(workflowId) && enabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
  useEffect(() => {
    if (enabled || !workflowId) return;
    const queryKey = queryKeys.workflowFundingBookOptions(workflowId);
    const query = client.getQueryCache().find({ queryKey, exact: true });
    // Hidden fields no longer own this read, but another active consumer may.
    if (query && !query.isActive()) void client.cancelQueries({ queryKey, exact: true });
  }, [client, enabled, workflowId]);
  return result;
}

function billingWorkflowSearch(params: WorkflowListParams) {
  const query = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  if (params.personFilterMode) query.set("personFilterMode", params.personFilterMode);
  if (params.sourceType) query.set("sourceType", params.sourceType);
  if (params.status) query.set("status", params.status);
  if (params.month) query.set("month", params.month);
  if (params.sortKey) query.set("sortKey", params.sortKey);
  if (params.sortDir) query.set("sortDir", params.sortDir);
  if (params.columnFilters && Object.keys(params.columnFilters).length) {
    query.set("columnFilters", JSON.stringify(params.columnFilters));
  }
  return query;
}

export async function fetchAllBillingWorkflows(params: WorkflowListParams, signal?: AbortSignal) {
  params = individualPeople(params);
  const limit = 100;
  const firstPage = await requestJson<PagedResponse<BillingWorkflow>>(
    `/api/billing-workflows?${billingWorkflowSearch({ ...params, limit, offset: 0 }).toString()}`,
    { signal },
  );
  const items = [...firstPage.items];
  const total = firstPage.page.total;

  for (let offset = limit; offset < total; offset += limit) {
    const nextPage = await requestJson<PagedResponse<BillingWorkflow>>(
      `/api/billing-workflows?${billingWorkflowSearch({ ...params, limit, offset }).toString()}`,
      { signal },
    );
    items.push(...nextPage.items);
  }

  return items;
}

export async function fetchWorkflowDetail(workflowId: string, signal?: AbortSignal) {
  return requestJson<{
    workflow: BillingWorkflow;
    versions: unknown[];
    events: BillingWorkflowEvent[];
    quantitySheetAttachments?: QuantitySheetPaperAttachment[];
  }>(`/api/billing-workflows/${encodeURIComponent(workflowId)}`, { signal });
}

export function useWorkflowDetail(workflowId: string) {
  return useQuery({
    queryKey: queryKeys.workflowDetail(workflowId),
    queryFn: ({ signal }) => fetchWorkflowDetail(workflowId, signal),
    enabled: Boolean(workflowId),
    staleTime: 0,
  });
}

export interface WorkflowScanList {
  items: BillingWorkflowAttachment[];
  workflowStatus: string;
}

export function useWorkflowRegistrationAttachments(workflowId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.workflowRegistrationAttachments(workflowId),
    queryFn: ({ signal }) =>
      requestJson<WorkflowScanList>(
        `/api/billing-workflows/${encodeURIComponent(workflowId)}?view=registration-attachments`,
        { signal },
      ),
    enabled: Boolean(workflowId) && enabled,
    staleTime: 0,
  });
}

export function downloadWorkflowAttachmentArchive(workflowId: string) {
  return requestDownload(`/api/billing-workflows/${encodeURIComponent(workflowId)}/attachments.zip`);
}

export type WorkflowScanSource = File | File[];

export function deleteWorkflowAttachment(workflowId: string, attachmentId: string) {
  return requestJson<{ workflowId: string; attachmentId: string }>(
    `/api/billing-workflows/${encodeURIComponent(workflowId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { method: "DELETE" },
  );
}

export async function uploadWorkflowAttachment(
  workflowId: string,
  kind: "settlement" | "reimbursement",
  source: WorkflowScanSource,
  fileName?: string,
) {
  const form = new FormData();
  const pages = Array.isArray(source) ? source : [source];
  pages.forEach((page, index) => {
    if (index === 0 && fileName) form.append("file", page, fileName);
    else form.append("file", page);
  });
  const payload = await requestMultipart<{ item?: BillingWorkflowAttachment }>(
    `/api/billing-workflows/${encodeURIComponent(workflowId)}/attachments?kind=${encodeURIComponent(kind)}`,
    form,
  );
  return payload.item;
}

export function useDeleteBillingWorkflow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteBillingWorkflow(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.reimbursementRoot });
      void client.invalidateQueries({ queryKey: ["billing-workflows"] });
      void client.invalidateQueries({ queryKey: queryKeys.settlementCandidatesRoot });
    },
  });
}

export async function recordWorkflowReimbursement(
  workflowId: string,
  reimbursementForms: Array<{ formNo: string; amount: number; fundingBookNo?: string }>,
) {
  const payload = await requestJson<Record<string, unknown>>(
    `/api/billing-workflows/${encodeURIComponent(workflowId)}/reimbursement-forms`,
    {
      method: "POST",
      body: JSON.stringify({ reimbursementForms }),
    },
  );
  return payload;
}

export function deleteBillingWorkflow(workflowId: string, note?: string) {
  return requestJson<{ ok: true }>(`/api/billing-workflows/${encodeURIComponent(workflowId)}`, {
    method: "DELETE",
    ...(note ? { body: JSON.stringify({ note }) } : {}),
  });
}
