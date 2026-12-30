import { useMemo, useState } from "react";
import { useWorkspaceMemory } from "../../../state/workspaceMemory";

type Preference = { enabled?: boolean; mutedWeek?: string };

// Identify a Beijing calendar week by its Monday, including weeks spanning New Year.
function beijingMonday() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function readPreference(key: string): Preference {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && typeof value === "object") {
      return {
        enabled: "enabled" in value && typeof value.enabled === "boolean" ? value.enabled : undefined,
        mutedWeek: "mutedWeek" in value && typeof value.mutedWeek === "string" ? value.mutedWeek : undefined,
      };
    }
  } catch {
    // Ignore invalid or unavailable browser storage.
  }
  return {};
}

export function useQuantityAnimalPreference(account?: string) {
  const key = "cageledger:quantity-animal:v1:" + (account ?? "");
  const initial = useMemo(() => (account ? readPreference(key) : {}), [account, key]);
  const [preference, setPreference] = useWorkspaceMemory<Preference>(key, initial);
  const [week] = useState(beijingMonday);
  const [hidden, setHidden] = useState(false);

  function remember(change: Preference) {
    if (!account) return;
    const next = { ...preference, ...change };
    setHidden(true);
    setPreference(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // The current account's workspace still remembers the choice.
    }
  }

  return {
    enabled: preference.enabled,
    setEnabled: (enabled: boolean) => remember({ enabled }),
    showGuide: Boolean(account) && !hidden && preference.mutedWeek !== week,
    hideGuide: () => setHidden(true),
    muteGuide: () => remember({ mutedWeek: beijingMonday() }),
  };
}
