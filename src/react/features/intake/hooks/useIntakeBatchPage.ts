import { useWorkspacePageSize } from "../../../hooks/useListPageSize";
import { useEffect, useMemo, useState } from "react";
import type { IntakeListParams } from "../../../api/contracts";
import { useIntakeBatches } from "../../../api/intake";
import { queryKeys } from "../../../api/queryKeys";
import { useWorkspaceMemory, useWorkspaceListScroll } from "../../../state/workspaceMemory";

export function useIntakeBatchPage(mode: "entry" | "batches") {
  const [page, setPage] = useWorkspaceMemory("intake-batches:page", 1);
  const [pageSize, setPageSize] = useWorkspacePageSize("intake-batches:pageSize");
  // Keep an unset initial key: the server puts undetermined dates first.
  const [sort, setSort] = useWorkspaceMemory<{ key: string; dir: "asc" | "desc" }>("intake-batches:sort", {
    key: "",
    dir: "desc",
  });
  const [filters, setFilters] = useWorkspaceMemory<Record<string, string[]>>("intake-batches:filters", {});
  const params = useMemo<IntakeListParams>(
    () => ({
      limit: pageSize,
      offset: (page - 1) * pageSize,
      status: "pending",
      sortKey: sort.key,
      sortDir: sort.dir,
      columnFilters: filters,
    }),
    [pageSize, page, sort.key, sort.dir, filters],
  );
  const query = useIntakeBatches(params, mode === "batches");
  const [displayedParams, setDisplayedParams] = useState(params);
  const displayed = useIntakeBatches(displayedParams, false);
  useEffect(() => {
    if (query.isSuccess && !query.isPlaceholderData) setDisplayedParams(params);
  }, [query.isSuccess, query.isPlaceholderData, params]);
  const data = query.data ?? displayed.data;
  const blocked = query.isFetching || query.isError || query.isPlaceholderData;
  useWorkspaceListScroll(
    mode === "batches" ? "intake-batches" : null,
    page,
    setPage,
    blocked ? undefined : query.data?.page,
    queryKeys.intakeRoot,
  );
  const scope = JSON.stringify([
    mode,
    Object.entries(filters)
      .filter(([, values]) => values.length)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, values]) => [key, [...values].sort()]),
  ]);
  return {
    page,
    pageSize,
    params,
    filters,
    query,
    data,
    scope,
    blocked,
    setPage,
    onPageSize: (value: number) => {
      setPageSize(value);
      setPage(1);
    },
    onSort: (key: string) => {
      setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }));
      setPage(1);
    },
    onFiltersChange: (next: Record<string, string[]>) => {
      setFilters(next);
      setPage(1);
    },
    onFilter: (key: string, values: string[]) => {
      setFilters((current) => {
        const next = { ...current };
        if (values.length) next[key] = values;
        else delete next[key];
        return next;
      });
      setPage(1);
    },
  };
}
