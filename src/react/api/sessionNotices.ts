import { focusManager, type QueryClient } from "@tanstack/react-query";
import { clearDiagnostics } from "../diagnostics/collector";
import type { SessionResponse } from "../../contracts/session";
import { queryKeys } from "./queryKeys";

type Notice = "identity" | "features" | "assistant" | "account";

const listeners = new WeakMap<QueryClient, BroadcastChannel>();

function openChannel() {
  try {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("cageledger:session");
  } catch {
    // Storage-restricted contexts still revalidate against the server on focus.
    return null;
  }
}

export function notifySessionChange(change: Notice, sender?: QueryClient) {
  // BroadcastChannel excludes the sending channel, not the whole document.
  // Reuse the listener when this client already applied the server response.
  const listener = sender && listeners.get(sender);
  const channel = listener ?? openChannel();
  if (!channel) return;
  try {
    channel.postMessage(change);
  } catch {
    // A failed notification must not turn a committed save into a failed mutation.
  } finally {
    if (!listener) channel.close();
  }
}

export function clearAccountData(client: QueryClient) {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.session[0] });
  clearDiagnostics();
}

export function watchSessionChanges(client: QueryClient) {
  const channel = openChannel();
  if (!channel) return;
  listeners.set(client, channel);
  channel.onmessage = ({ data }) => {
    if (data !== "identity" && data !== "features" && data !== "assistant" && data !== "account") return;
    // Never accept credentials, configuration or permissions from another tab.
    if (data === "identity") {
      void client.cancelQueries({ queryKey: queryKeys.session });
      clearAccountData(client);
      client.setQueryData<SessionResponse>(queryKeys.session, { user: null });
    } else if (!client.getQueryData<SessionResponse>(queryKeys.session)?.user) {
      return;
    }
    const refetchType = focusManager.isFocused() ? "active" : "none";
    // A response started before the notice must not clear a hidden tab's invalidation.
    if (refetchType === "none" && data !== "identity") void client.cancelQueries({ queryKey: queryKeys.session });
    void client.invalidateQueries({ queryKey: queryKeys.session, refetchType });
    if (data === "assistant") {
      if (refetchType === "none") void client.cancelQueries({ queryKey: queryKeys.assistantSettings });
      void client.invalidateQueries({ queryKey: queryKeys.assistantSettings, refetchType });
    }
  };
  return () => {
    if (listeners.get(client) === channel) listeners.delete(client);
    channel.close();
  };
}
