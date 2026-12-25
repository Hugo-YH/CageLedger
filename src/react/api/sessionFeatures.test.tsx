import { BroadcastChannel } from "node:worker_threads";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useLogin, useLogout, useSession } from "./session";
import { queryKeys } from "./queryKeys";
import { useSystemFeatures } from "./systemFeatures";
import { useAssistantAccess } from "./assistantSettings";
import { watchSessionChanges } from "./sessionNotices";

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("requests combined features and clears a prior account cache on login", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, { user: { id: "old" } });
  client.setQueryData(queryKeys.systemFeatures, { enabled: { cages: false } });
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ user: { id: "new" }, features: { enabled: { cages: true }, updatedAt: null } }));
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(useLogin, { wrapper });
  await act(async () => {
    await result.current.mutateAsync({ username: "new", password: "pw" });
  });
  expect(fetchSpy).toHaveBeenCalledWith(
    "/api/auth/login",
    expect.objectContaining({
      body: JSON.stringify({ username: "new", password: "pw", includeFeatures: true, includeAssistantAccess: true }),
    }),
  );
  expect(client.getQueryData(queryKeys.systemFeatures)).toBeUndefined();
  expect(client.getQueryData<{ user: { id: string } }>(queryKeys.session)?.user.id).toBe("new");
  client.clear();
});

it("clears previous account configuration when a session refresh changes identity", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  client.setQueryData(queryKeys.session, { user: { id: "old" } });
  client.setQueryData(queryKeys.systemFeatures, { enabled: { cages: false } });
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ user: { id: "new" }, features: { enabled: { cages: true }, updatedAt: null } }));
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(useSession, { wrapper });
  await waitFor(() => expect(result.current.data?.user?.id).toBe("new"));
  expect(fetchSpy.mock.calls[0][0]).toBe("/api/auth/me?include=workspace");
  expect(client.getQueryData(queryKeys.systemFeatures)).toBeUndefined();
  client.clear();
});

const workspace = {
  user: { id: "reader", role: "room_admin", active: true, roomIds: ["a"] },
  features: { enabled: { cages: true }, updatedAt: null },
  assistantAccess: { canUse: true, dataScope: "authorized" },
};

function mountWorkspace() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, gcTime: Infinity } } });
  client.setQueryData(queryKeys.session, workspace);
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const hook = renderHook(
    () => ({
      session: useSession(),
      menu: useSystemFeatures(),
      settings: useSystemFeatures(),
      access: useAssistantAccess("reader"),
      other: useAssistantAccess("other"),
    }),
    { wrapper },
  );
  return { client, ...hook };
}

it("shares one foreground check, pauses hidden tabs and revalidates revocation on focus", async () => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(Response.json(workspace)));
  const { result, unmount } = mountWorkspace();
  expect(result.current.access.data?.canUse).toBe(true);
  expect(result.current.other.data).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(fetch).toHaveBeenCalledTimes(10);
  expect(new Set(fetch.mock.calls.map(([url]) => url))).toEqual(new Set(["/api/auth/me?include=workspace"]));
  focusManager.setFocused(false);
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(fetch).toHaveBeenCalledTimes(10);
  fetch.mockResolvedValueOnce(
    Response.json({ ...workspace, features: { enabled: { cages: false } }, assistantAccess: null }),
  );
  await act(async () => {
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(fetch).toHaveBeenCalledTimes(11);
  expect(result.current.menu.data?.enabled.cages).toBe(false);
  expect(result.current.settings.data).toBe(result.current.menu.data);
  expect(result.current.access.data).toBeUndefined();
  unmount();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetch).toHaveBeenCalledTimes(11);
});

it("drops protected data on a same-account scope change and stops polling after expiry", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ ...workspace, user: { ...workspace.user, roomIds: [] } }))
    .mockResolvedValueOnce(Response.json({ error: "请登录" }, { status: 401 }));
  const { client } = mountWorkspace();
  client.setQueryData(["private"], { item: "restricted" });
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(client.getQueryData(["private"])).toBeUndefined();
  await act(() => vi.advanceTimersByTimeAsync(300_000));
  expect(client.getQueryData(queryKeys.session)).toEqual({ user: null });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps the login response in the sending tab and clears only peers on identity notices", async () => {
  vi.stubGlobal("BroadcastChannel", BroadcastChannel);
  const post = vi.spyOn(BroadcastChannel.prototype, "postMessage");
  const client = new QueryClient();
  const peer = new QueryClient();
  const close = watchSessionChanges(client);
  const closePeer = watchSessionChanges(peer);
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(workspace))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const { result } = renderHook(() => ({ login: useLogin(), logout: useLogout() }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  try {
    peer.setQueryData(queryKeys.session, { user: { id: "previous" } });
    peer.setQueryData(["private"], "previous data");
    await act(async () => {
      await result.current.login.mutateAsync({ username: "reader", password: "pw" });
    });
    await waitFor(() => expect(peer.getQueryData(queryKeys.session)).toEqual({ user: null }));
    expect(client.getQueryData(queryKeys.session)).toEqual(workspace);
    expect(client.getQueryState(queryKeys.session)?.isInvalidated).toBe(false);
    expect(peer.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
    expect(peer.getQueryData(["private"])).toBeUndefined();

    peer.setQueryData(queryKeys.session, workspace);
    peer.setQueryData(["private"], "current data");
    await act(async () => {
      await result.current.logout.mutateAsync();
    });
    await waitFor(() => expect(peer.getQueryData(queryKeys.session)).toEqual({ user: null }));
    expect(client.getQueryData(queryKeys.session)).toEqual({ user: null });
    expect(client.getQueryState(queryKeys.session)?.isInvalidated).toBe(false);
    expect(peer.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
    expect(peer.getQueryData(["private"])).toBeUndefined();
    expect(post.mock.calls).toEqual([["identity"], ["identity"]]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/auth/login", "/api/auth/logout"]);
  } finally {
    close?.();
    closePeer?.();
    client.clear();
    peer.clear();
  }
});

it("revalidates cross-tab signals on the server and never trusts a message as a grant", async () => {
  vi.useFakeTimers();
  focusManager.setFocused(false);
  const channel = { onmessage: vi.fn<(event: { data: unknown }) => void>(), close: vi.fn() };
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      constructor() {
        return channel;
      }
    },
  );
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(Response.json(workspace)));
  const { client } = mountWorkspace();
  const close = watchSessionChanges(client);
  channel.onmessage({ data: { user: { role: "admin" } } });
  expect(client.getQueryState(queryKeys.session)?.isInvalidated).toBe(false);
  channel.onmessage({ data: "features" });
  expect(client.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => {
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockImplementationOnce(() => new Promise<Response>(() => undefined));
  void client.refetchQueries({ queryKey: queryKeys.session });
  const signal = fetch.mock.calls[1][1]?.signal;
  expect(signal?.aborted).toBe(false);
  focusManager.setFocused(false);
  channel.onmessage({ data: "assistant" });
  expect(signal?.aborted).toBe(true);
  expect(client.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
  client.setQueryData(["private"], "secret");
  channel.onmessage({ data: "identity" });
  expect(client.getQueryData(queryKeys.session)).toEqual({ user: null });
  expect(client.getQueryData(["private"])).toBeUndefined();
  close?.();
  expect(channel.close).toHaveBeenCalledOnce();
});

it("preserves the account on temporary errors but hides assistant access until revalidation succeeds", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ error: "繁忙" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(workspace));
  const { result } = mountWorkspace();
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(result.current.session.data?.user?.id).toBe("reader");
  expect(result.current.access.data).toBeUndefined();
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(result.current.access.data?.canUse).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});
