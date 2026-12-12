import { createContext, useContext, useMemo } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useWorkspaceMemory } from "../../state/workspaceMemory";

export type ListDensity = "middle" | "small";

export const TableAccount = createContext<string | undefined>(undefined);
export function useTableIdentity(key?: string) {
  const account = useContext(TableAccount);
  return account && key ? JSON.stringify([account, key]) : key;
}

type Preference = { density: ListDensity; hidden: string[] };
const standard: Preference = { density: "middle", hidden: [] };
type Sort = { key?: string; dir?: string };

function readPreference(key: string, labels: Record<string, string>): Preference {
  try {
    const entry: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (!entry || typeof entry !== "object" || !("hidden" in entry) || !Array.isArray(entry.hidden)) return standard;
    return {
      density: "density" in entry && entry.density === "small" ? "small" : "middle",
      hidden: entry.hidden.filter((id): id is string => typeof id === "string" && Object.hasOwn(labels, id)),
    };
  } catch {
    return standard;
  }
}

/** Persist only explicitly optional display keys. Filters, values and selections never enter this store. */
export function useListPresentation(
  list: string,
  labels: Record<string, string>,
  filters: Record<string, string[]>,
  sort?: Sort,
) {
  const account = useContext(TableAccount);
  const mobile = useIsMobileLayout();
  const key = "cageledger:list-layout:v1:" + JSON.stringify([account, list]);
  const initial = useMemo(() => (account ? readPreference(key, labels) : standard), [account, key, labels]);
  const [value, setValue] = useWorkspaceMemory(key, initial);
  const [phoneDensity, setPhoneDensity] = useWorkspaceMemory<ListDensity>(list + ":mobile-density", "middle");
  const sortKey = sort?.key;
  const sortDir = sort?.dir;
  // Keep memoized tables stable when a surrounding dialog or task changes.
  return useMemo(() => {
    const mandatory = (id: string) => id === sortKey || Boolean(filters[id]?.length);
    const hidden = value.hidden.filter((id) => Object.hasOwn(labels, id) && !mandatory(id));
    function save(next: Preference) {
      setValue(next);
      if (!account) return;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Private browsing may deny storage. The workspace still remembers the choice.
      }
    }
    return {
      density: mobile ? phoneDensity : value.density,
      setDensity: (density: ListDensity) => (mobile ? setPhoneDensity(density) : save({ ...value, density })),
      labels,
      mandatory,
      hidden,
      sort: sortKey ? { key: sortKey, dir: sortDir } : undefined,
      show(id: string, visible: boolean) {
        if (!Object.hasOwn(labels, id) || mandatory(id)) return;
        save({
          ...value,
          hidden: visible ? value.hidden.filter((v) => v !== id) : [...new Set([...value.hidden, id])],
        });
      },
      restore: () => save(standard),
    };
  }, [account, filters, key, labels, mobile, phoneDensity, setPhoneDensity, setValue, sortKey, sortDir, value]);
}

export type ListPresentation = ReturnType<typeof useListPresentation>;
