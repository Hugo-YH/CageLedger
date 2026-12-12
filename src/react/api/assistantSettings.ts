import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  AssistantAccessResponse,
  AssistantSettingsResponse,
  SaveAssistantSettings,
} from "../../contracts/assistantSettings";
import { requestJson } from "./client";
import { isMutationActorCurrent, mutationActor } from "./mutationCache";
import { queryKeys } from "./queryKeys";
import { useSession } from "./session";
import { notifySessionChange } from "./sessionNotices";

const endpoint = "/api/assistant/settings";
const refreshPolicy = {
  retry: false,
  staleTime: 15_000,
  refetchInterval: 60_000,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const;

export function useAssistantAccess(accountId: string) {
  const session = useSession(false);
  const current = Boolean(accountId) && session.data?.user?.id === accountId;
  const access = session.data?.assistantAccess;
  const fallback = useQuery({
    ...refreshPolicy,
    queryKey: queryKeys.assistantAccess(accountId),
    enabled: current && access === undefined && !session.isError,
    queryFn: ({ signal }) => requestJson<AssistantAccessResponse>("/api/assistant/access", { signal }),
  });
  if (!current || session.isError || access === null) return { data: undefined, isError: true };
  return access === undefined ? fallback : { data: access, isError: false };
}

export function useAssistantSettings() {
  return useQuery({
    ...refreshPolicy,
    queryKey: queryKeys.assistantSettings,
    queryFn: ({ signal }) => requestJson<AssistantSettingsResponse>(endpoint, { signal }),
  });
}

export function useSaveAssistantSettings() {
  const client = useQueryClient();
  const settings = { queryKey: queryKeys.assistantSettings };
  return useMutation({
    mutationFn: (body: SaveAssistantSettings) =>
      requestJson<AssistantSettingsResponse>(endpoint, { method: "PUT", body: JSON.stringify(body) }),
    onMutate: async () => {
      const actor = mutationActor(client);
      await client.cancelQueries(settings);
      return actor;
    },
    onSuccess: async (response, _variables, actor) => {
      notifySessionChange("assistant");
      if (!isMutationActorCurrent(client, actor)) return;
      await client.cancelQueries(settings);
      if (!isMutationActorCurrent(client, actor)) return;
      client.setQueryData(queryKeys.assistantSettings, response);
      void client.invalidateQueries({ queryKey: queryKeys.session });
      void client.invalidateQueries({ queryKey: queryKeys.assistantAccessRoot });
      void client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot });
    },
  });
}
