import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { WorkspaceSessionResponse } from "../../contracts/administration";
import type { SessionResponse, SessionUser } from "./contracts";
import { ApiError, requestJson } from "./client";
import { queryKeys } from "./queryKeys";
import { clearAccountData, notifySessionChange } from "./sessionNotices";

export function sessionScope(user: SessionUser | null) {
  return (
    user && JSON.stringify([user.id, user.role, user.active, user.billingLockAllowed, [...(user.roomIds ?? [])].sort()])
  );
}

export function useSession(enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: async ({ signal }) => {
      const initial = client.getQueryData(queryKeys.session) === undefined;
      let response: WorkspaceSessionResponse;
      try {
        const path = initial
          ? "/api/auth/me?include=workspace&includeAnnouncements=1"
          : "/api/auth/me?include=workspace";
        response = await requestJson<WorkspaceSessionResponse>(path, { signal });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        response = { user: null };
      }
      signal.throwIfAborted();
      const { releaseAnnouncements, ...session } = response;
      const previous = client.getQueryData<SessionResponse>(queryKeys.session);
      if (previous?.user && sessionScope(previous.user) !== sessionScope(session.user)) {
        clearAccountData(client);
      }
      if (initial && session.user && Array.isArray(releaseAnnouncements?.acknowledgedVersions)) {
        const key = [...queryKeys.releaseAnnouncementHistory, session.user.id];
        // Do not roll back a confirmation that completed while authentication was pending.
        if (client.getQueryData(key) === undefined) client.setQueryData(key, releaseAnnouncements);
      }
      return session;
    },
    retry: false,
    refetchInterval: (query) => (query.state.data?.user ? 60_000 : false),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: (query) => Boolean(query.state.data?.user || query.state.isInvalidated),
    refetchOnReconnect: true,
    enabled,
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (credentials: { username: string; password: string }) =>
      requestJson<SessionResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ ...credentials, includeFeatures: true, includeAssistantAccess: true }),
      }),
    onSuccess: async (session) => {
      await client.cancelQueries({ queryKey: queryKeys.session });
      clearAccountData(client);
      client.setQueryData(queryKeys.session, session);
      notifySessionChange("identity", client);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => requestJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: queryKeys.session });
      clearAccountData(client);
      client.setQueryData<SessionResponse>(queryKeys.session, { user: null });
      notifySessionChange("identity", client);
    },
  });
}
