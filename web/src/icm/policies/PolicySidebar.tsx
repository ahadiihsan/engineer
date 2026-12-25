import { RiAddLine, RiCloseLine, RiFileList3Line } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { ScrollFade } from "@/ds/ScrollFade";
import { Segmented } from "@/ds/Segmented";
import { Spinner } from "@/ds/Spinner";
import { SearchField } from "@/ds/TextField";
import { NewPolicyForm } from "./NewPolicyForm";
import { policyCompositeKey } from "./policyDrafts";
import { PolicyRow } from "./PolicyRow";
import type { PolicyLibrary, ScopeFilter } from "./usePolicyLibrary";

/** Finding, picking and creating policies. */
export function PolicySidebar({ library }: { library: PolicyLibrary }) {
  const {
    policies,
    filteredPolicies,
    loadingPolicies,
    policiesError,
    refreshPolicies,
    scopeFilter,
    setScopeFilter,
    searchQuery,
    setSearchQuery,
    selectedKey,
    handleSelectPolicy,
    form,
    listFade,
  } = library;
  const { isCreating, setIsCreating, setCreateError } = form;

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-line bg-surface md:w-80 md:border-e md:border-b-0">
      <div className="flex shrink-0 flex-col gap-3 border-b border-line p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-heading text-ink">Policies</h2>
          <Button
            variant={isCreating ? "secondary" : "primary"}
            size="small"
            icon={isCreating ? RiCloseLine : RiAddLine}
            onPress={() => {
              setIsCreating((prev) => !prev);
              setCreateError(null);
            }}
          >
            {isCreating ? "Cancel" : "New Policy"}
          </Button>
        </div>

        {isCreating && <NewPolicyForm form={form} />}

        <Segmented<ScopeFilter>
          label="Filter policies by scope"
          isWide
          value={scopeFilter}
          options={[
            { id: "all", label: "All" },
            { id: "global", label: "Global" },
            { id: "workspace", label: "Workspace" },
          ]}
          onChange={setScopeFilter}
        />

        <SearchField
          label="Filter policies"
          placeholder="Search policies…"
          size="small"
          value={searchQuery}
          onChange={setSearchQuery}
        />
      </div>

      <div className="relative md:min-h-0 md:flex-1">
        <div
          onScroll={listFade.onScroll}
          className="max-h-64 overflow-y-auto p-3 md:h-full md:max-h-none"
        >
          {loadingPolicies ? (
            <div className="flex items-center justify-center gap-2 py-8 text-compact font-normal text-ink-soft">
              <Spinner size="small" label="Loading policies" />
              <span>Loading policies…</span>
            </div>
          ) : policiesError ? (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-panel border border-fail bg-fail/8 p-3 text-caption font-normal text-fail"
            >
              <span>{policiesError}</span>
              <Button
                variant="secondary"
                size="tiny"
                onPress={() => void refreshPolicies()}
              >
                Retry
              </Button>
            </div>
          ) : filteredPolicies.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-panel border border-dashed border-line bg-ground px-4 py-8 text-center">
              <RiFileList3Line
                className="size-6 text-ink-soft"
                aria-hidden
              />
              <p className="text-compact text-ink">
                {policies.length === 0
                  ? "No context policies yet"
                  : "No policies match this filter"}
              </p>
              <p className="text-caption font-normal text-ink-soft">
                {policies.length === 0
                  ? "Create a reusable policy to standardize mounted files, exclusions, and repo write targets."
                  : "Try clearing your search or switching scope filter."}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {filteredPolicies.map((summary) => (
                <PolicyRow
                  key={policyCompositeKey(summary.scope, summary.id)}
                  summary={summary}
                  isSelected={
                    selectedKey?.scope === summary.scope &&
                    selectedKey?.id === summary.id
                  }
                  onSelect={() => handleSelectPolicy(summary)}
                />
              ))}
            </ul>
          )}
        </div>
        <ScrollFade
          progress={listFade.progress}
        />
      </div>
    </aside>
  );
}
