import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { AssistantSettingsResponse, SaveAssistantSettings } from "../../contracts/assistantSettings";
import { requestJson } from "./client";
import { queryKeys } from "./queryKeys";

const endpoint = "/api/assistant/settings";

export function useAssistantSettings({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.assistantSettings,
    queryFn: ({ signal }) => requestJson<AssistantSettingsResponse>(endpoint, { signal }),
    enabled,
    retry: false,
    staleTime: 15_000,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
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
      void client.invalidateQueries({ queryKey: queryKeys.auditEventsRoot });
    },
  });
}
