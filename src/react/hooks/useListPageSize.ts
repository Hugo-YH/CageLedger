import { useState } from "react";
import { DEFAULT_LIST_PAGE_SIZE, MOBILE_LIST_PAGE_SIZE } from "../api/pagination";
import { useWorkspaceMemory } from "../state/workspaceMemory";
import { useIsMobileLayout } from "./useIsMobileLayout";

// Use the layout only to initialize the list. Resizing must not change the current page or selection.
function useDefaultPageSize(): number {
  return useIsMobileLayout() ? MOBILE_LIST_PAGE_SIZE : DEFAULT_LIST_PAGE_SIZE;
}

export function useListPageSize() {
  return useState(useDefaultPageSize());
}

export function useWorkspacePageSize(key: string) {
  return useWorkspaceMemory(key, useDefaultPageSize());
}
