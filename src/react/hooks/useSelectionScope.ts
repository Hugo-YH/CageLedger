import { useOperationFeedback } from "./useOperationFeedback";
import { useEffect, useRef } from "react";
import { createClientId } from "../../domain/id";

/** Scope excludes pagination and ordering; callers invalidate in-flight selection requests in reset. */
export function useSelectionScope(scopeKey: string, onReset: () => void, hasSelection: boolean) {
  const previousScope = useRef(scopeKey);
  const { message } = useOperationFeedback();
  useEffect(() => {
    if (previousScope.current === scopeKey) return;
    previousScope.current = scopeKey;
    onReset();
    // Each cleared selection is a new action. Reusing the text as the key
    // can make a later notice expire on the previous notice's timer.
    if (hasSelection) void message.info("范围已变化，已清空选择", `selection-cleared:${createClientId()}`);
  }, [scopeKey, onReset, hasSelection, message]);
}
