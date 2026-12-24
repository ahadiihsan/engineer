import { useEffect, useMemo, useRef, useState } from "react";
import type { PolicySummary } from "../../types";

export const POLICY_PICKER_PAGE_SIZE = 100;

export type PolicyScopeFilter = "all" | PolicySummary["scope"];

export type PolicyPickerState = ReturnType<typeof usePolicyPicker>;

/** The search, the scope filter and the paging of the "Attach context policy" list. */
export function usePolicyPicker(policies: PolicySummary[]) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<PolicyScopeFilter>("all");
  const [visibleLimit, setVisibleLimit] = useState(POLICY_PICKER_PAGE_SIZE);
  const searchRef = useRef<HTMLInputElement>(null);

  const available = useMemo(
    () => policies.filter((policy) => policy.versions.length > 0),
    [policies],
  );

  const scopeCounts = useMemo(() => {
    let global = 0;
    let workspace = 0;
    for (const policy of available) {
      if (policy.scope === "global") global += 1;
      else workspace += 1;
    }
    return { all: available.length, global, workspace };
  }, [available]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return available.filter((policy) => {
      if (scopeFilter !== "all" && policy.scope !== scopeFilter) return false;
      if (!needle) return true;
      return (
        policy.name.toLocaleLowerCase().includes(needle)
        || policy.id.toLocaleLowerCase().includes(needle)
        || policy.description.toLocaleLowerCase().includes(needle)
      );
    });
  }, [available, scopeFilter, query]);

  const shownPolicies = useMemo(
    () => filtered.slice(0, visibleLimit),
    [filtered, visibleLimit],
  );
  const remainingCount = filtered.length - shownPolicies.length;

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery("");
      setScopeFilter("all");
      setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
    }
  }

  function search(text: string) {
    setQuery(text);
    setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
  }

  function clearSearch() {
    search("");
    searchRef.current?.focus();
  }

  function filterByScope(scope: PolicyScopeFilter) {
    setScopeFilter(scope);
    setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
  }

  function clearFilters() {
    setScopeFilter("all");
    clearSearch();
  }

  function showMore() {
    setVisibleLimit((prev) => prev + POLICY_PICKER_PAGE_SIZE);
  }

  const scopeOptions: Array<{ id: PolicyScopeFilter; label: string; count: number }> = [
    { id: "all", label: "All", count: scopeCounts.all },
    { id: "global", label: "Global", count: scopeCounts.global },
    { id: "workspace", label: "Workspace", count: scopeCounts.workspace },
  ];

  return {
    open, handleOpenChange, available, query, search, clearSearch, searchRef,
    scopeFilter, scopeOptions, filterByScope, shownPolicies, remainingCount, showMore, clearFilters,
  };
}
