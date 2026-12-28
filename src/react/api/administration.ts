import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  AuditEvent,
  CageRack,
  CageRoom,
  CageSlot,
  IacucIndexStatus,
  ManagedUser,
  PagedResponse,
  PrincipalIdentity,
  ReleaseAnnouncementStatus,
  ReleaseAnnouncementHistory,
  SessionResponse,
  SystemEnvironment,
  SystemPerformanceHistory,
  SystemInfo,
  SystemUpdateStatus,
} from "./contracts";
import { requestJson, requestMultipart } from "./client";
import { queryKeys } from "./queryKeys";
import { notifySessionChange } from "./sessionNotices";

export function useUsers(enabled = true) {
  return useQuery({
    queryKey: queryKeys.users,
    queryFn: ({ signal }) => requestJson<{ users: ManagedUser[] }>("/api/users", { signal }),
    enabled,
  });
}

export function useSaveUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      user,
      expectedUpdatedAt,
    }: {
      id?: string;
      user: Partial<ManagedUser> & { password?: string };
      expectedUpdatedAt?: string;
    }) =>
      requestJson<{ user: ManagedUser }>(id ? `/api/users/${encodeURIComponent(id)}` : "/api/users", {
        method: id ? "PUT" : "POST",
        body: JSON.stringify({ ...user, expectedUpdatedAt: id ? expectedUpdatedAt : "" }),
      }),
    onSuccess: ({ user }) => {
      if (client.getQueryData<SessionResponse>(queryKeys.session)?.user?.id === user.id) {
        notifySessionChange("account");
        void client.invalidateQueries({ queryKey: queryKeys.session });
      }
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.users }),
        client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot }),
      ]);
    },
  });
}

export function useDeleteUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => requestJson<{ ok: true }>(`/api/users/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.users }),
        client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot }),
      ]),
  });
}

export interface InfrastructurePayload {
  rooms?: CageRoom[];
  roomUpdates?: CageRoom[];
  racks?: CageRack[];
  rackUpdates?: CageRack[];
  rackDeletes?: string[];
  slots?: CageSlot[];
  slotDeletes?: string[];
}

function invalidateRoomData(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ["bootstrap"] });
  void client.invalidateQueries({ queryKey: queryKeys.infrastructure });
  void client.invalidateQueries({ queryKey: queryKeys.roomDirectoryRoot });
  void client.invalidateQueries({ queryKey: queryKeys.quantitySheetRooms });
  // The room species determines which saved balances can supply missing cage counts.
  void client.invalidateQueries({ queryKey: ["quantity-sheets", "detail"] });
  void client.invalidateQueries({ queryKey: ["husbandry", "monthlyCages"] });
}

export function useSaveInfrastructure() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (payload: InfrastructurePayload) =>
      requestJson<InfrastructurePayload>("/api/infrastructure", { method: "POST", body: JSON.stringify(payload) }),
    onSuccess: () => invalidateRoomData(client),
  });
}

export function useDeleteRoom() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => requestJson<{ ok: true }>(`/api/rooms/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => invalidateRoomData(client),
  });
}

export function usePrincipalIdentities(enabled = true) {
  return useQuery({
    queryKey: queryKeys.principalIdentities,
    queryFn: ({ signal }) => requestJson<{ items: PrincipalIdentity[] }>("/api/principal-identities", { signal }),
    enabled,
  });
}
export function useSavePrincipalIdentity() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (item: PrincipalIdentity) =>
      requestJson<{ item: PrincipalIdentity }>(`/api/principal-identities/${encodeURIComponent(item.pi)}`, {
        method: "PUT",
        body: JSON.stringify({ ...item, expectedUpdatedAt: item.updatedAt }),
      }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.principalIdentities }),
        client.invalidateQueries({ queryKey: queryKeys.dashboardOverviewRoot }),
      ]),
  });
}
export function useIacucStatus() {
  return useQuery({
    queryKey: queryKeys.iacucStatus,
    queryFn: ({ signal }) => requestJson<IacucIndexStatus>("/api/iacuc-index/status", { signal }),
  });
}

export function useAuditEvents(limit: number, offset: number) {
  const params = { limit, offset };
  return useQuery<PagedResponse<AuditEvent>>({
    queryKey: queryKeys.auditEvents(params),
    placeholderData: (previous) => previous,
    queryFn: ({ signal }) =>
      requestJson<PagedResponse<AuditEvent>>(`/api/audit-events?limit=${limit}&offset=${offset}`, { signal }),
  });
}
export function useSystemInfo(enabled = true) {
  return useQuery({
    queryKey: queryKeys.systemInfo,
    enabled,
    queryFn: ({ signal }) => requestJson<SystemInfo>("/api/system/info", { signal }),
  });
}
export function useSystemEnvironment(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.systemEnvironment,
    queryFn: ({ signal }) => requestJson<SystemEnvironment>("/api/system/environment", { signal }),
    enabled,
    retry: false,
  });
}
export function useSystemPerformanceHistory(hours: number, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.systemPerformanceHistory(hours),
    queryFn: ({ signal }) =>
      requestJson<SystemPerformanceHistory>(`/api/system/performance-history?hours=${hours}`, { signal }),
    enabled,
    retry: false,
  });
}
export function useSystemUpdate(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.systemUpdate,
    queryFn: ({ signal }) => requestJson<SystemUpdateStatus>("/api/system/update-check", { signal }),
    enabled,
    retry: false,
  });
}

export function useReleaseAnnouncement(version: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.releaseAnnouncement(version),
    queryFn: ({ signal }) =>
      requestJson<ReleaseAnnouncementStatus>(`/api/release-announcements/${encodeURIComponent(version)}`, {
        signal,
      }),
    enabled: enabled && Boolean(version),
    retry: false,
  });
}

export function useReleaseAnnouncementHistory(actorId: string) {
  return useQuery({
    queryKey: [...queryKeys.releaseAnnouncementHistory, actorId],
    queryFn: ({ signal }) => requestJson<ReleaseAnnouncementHistory>("/api/release-announcements", { signal }),
    retry: false,
  });
}

export function useAcknowledgeReleaseAnnouncements(actorId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (versions: string[]) =>
      requestJson<ReleaseAnnouncementHistory>("/api/release-announcements/acknowledge", {
        method: "POST",
        body: JSON.stringify({ versions }),
      }),
    onSuccess: (history) => {
      if (client.getQueryData<SessionResponse>(queryKeys.session)?.user?.id !== actorId) return;
      client.setQueryData([...queryKeys.releaseAnnouncementHistory, actorId], history);
      for (const version of history.acknowledgedVersions) {
        client.setQueryData(queryKeys.releaseAnnouncement(version), { version, acknowledged: true });
      }
    },
  });
}

export function useAcknowledgeReleaseAnnouncement(version: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      requestJson<ReleaseAnnouncementStatus>(`/api/release-announcements/${encodeURIComponent(version)}/acknowledge`, {
        method: "POST",
      }),
    onSuccess: (status) => {
      client.setQueryData(queryKeys.releaseAnnouncement(version), status);
      void client.invalidateQueries({ queryKey: queryKeys.releaseAnnouncementHistory });
    },
  });
}

export async function uploadFile<T>(url: string, file: File) {
  const body = new FormData();
  body.set("file", file);
  return requestMultipart<T>(url, body);
}
