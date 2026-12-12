import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { SessionResponse } from "../../contracts/session";
import type { SystemFeatureFlags, SystemFeatures, SystemFeaturesResponse } from "../../contracts/systemFeatures";
import { requestJson } from "./client";
import { isMutationActorCurrent, mutationActor } from "./mutationCache";
import { queryKeys } from "./queryKeys";
import { useSession } from "./session";
import { notifySessionChange } from "./sessionNotices";

const endpoint = "/api/system/features";

/** Shared feature configuration. The query exposes `item` directly for shell consumers. */
export function useSystemFeatures() {
  const session = useSession(false);
  const combined = session.data?.user ? session.data.features : undefined;
  const fallback = useQuery({
    queryKey: queryKeys.systemFeatures,
    enabled: !combined && session.data?.user !== null,
    retry: false,
    queryFn: async ({ signal }): Promise<SystemFeatures> => {
      const response = await requestJson<SystemFeaturesResponse>(endpoint, { signal });
      return response.item;
    },
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  if (!combined) return fallback;
  return {
    data: combined,
    isPending: false,
    isError: session.isError,
    isFetching: session.isFetching,
    refetch: session.refetch,
  };
}

export function useSaveSystemFeatures() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ enabled, expectedUpdatedAt }: { enabled: SystemFeatureFlags; expectedUpdatedAt: string | null }) =>
      requestJson<SystemFeaturesResponse>(endpoint, {
        method: "PUT",
        body: JSON.stringify({ enabled, expectedUpdatedAt }),
      }),
    onMutate: async () => {
      const actor = mutationActor(client);
      await client.cancelQueries({ queryKey: queryKeys.systemFeatures });
      return actor;
    },
    onSuccess: async (response, _variables, actor) => {
      notifySessionChange("features");
      if (!isMutationActorCurrent(client, actor)) return;
      await Promise.all([
        client.cancelQueries({ queryKey: queryKeys.systemFeatures }),
        client.cancelQueries({ queryKey: queryKeys.session }),
      ]);
      if (!isMutationActorCurrent(client, actor)) return;
      client.setQueryData(queryKeys.systemFeatures, response.item);
      client.setQueryData<SessionResponse>(queryKeys.session, (session) =>
        session?.user ? { ...session, features: response.item } : session,
      );
      void client.invalidateQueries({ queryKey: ["audit-events"] });
    },
  });
}
