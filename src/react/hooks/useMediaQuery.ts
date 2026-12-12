import { useSyncExternalStore } from "react";

function createMediaStore(query: string) {
  const media = window.matchMedia(query);
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => media.matches,
    subscribe: (listener: () => void) => {
      if (listeners.size === 0) {
        if (typeof media.addEventListener === "function") media.addEventListener("change", notify);
        else media.addListener(notify);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          if (typeof media.removeEventListener === "function") media.removeEventListener("change", notify);
          else media.removeListener(notify);
        }
      };
    },
  };
}

const stores = new WeakMap<typeof window.matchMedia, Map<string, ReturnType<typeof createMediaStore>>>();
const fallback = { get: () => false, subscribe: () => () => undefined };

function mediaStore(query: string) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return fallback;
  let registry = stores.get(window.matchMedia);
  if (!registry) {
    registry = new Map();
    stores.set(window.matchMedia, registry);
  }
  let store = registry.get(query);
  if (!store) {
    store = createMediaStore(query);
    registry.set(query, store);
  }
  return store;
}

/** One native listener for the whole mounted list, including per-row controls. */
export function useMediaQuery(query: string) {
  const store = mediaStore(query);
  return useSyncExternalStore(store.subscribe, store.get, fallback.get);
}
