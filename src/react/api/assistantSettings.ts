import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type {
  AssistantAccessResponse,
  AssistantSettingsResponse,
  SaveAssistantSettings,
} from "../../contracts/assistantSettings";
import { requestJson } from "./client";
import { queryKeys } from "./queryKeys";

const endpoint = "/api/assistant/settings";
const refreshPolicy = {
  retry: false,
  staleTime: 15_000,
  refetchInterval: 15_000,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const;

export function useAssistantAccess(accountId: string) {
  return useQuery({
    ...refreshPolicy,
    queryKey: queryKeys.assistantAccess(accountId),
    queryFn: ({ signal }) => requestJson<AssistantAccessResponse>("/api/assistant/access", { signal }),
  });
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
    onMutate: () => client.cancelQueries(settings),
    onSuccess: async (response) => {
      await client.cancelQueries(settings);
      client.setQueryData(queryKeys.assistantSettings, response);
      void client.invalidateQueries({ queryKey: queryKeys.assistantAccessRoot });
      void client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot });
    },
  });
}
