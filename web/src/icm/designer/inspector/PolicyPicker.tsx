import { useMemo } from "react";
import { Button as AriaButton } from "react-aria-components";
import { RiAddLine, RiCheckLine, RiCloseLine, RiSearchLine } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Popover } from "@/ds/Popover";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { readable } from "../../fields";
import type { PolicyRef, PolicySummary } from "../../types";
import { POLICY_PICKER_PAGE_SIZE, type PolicyPickerState } from "./usePolicyPicker";

function PolicyFilters({ picker }: { picker: PolicyPickerState }) {
  const { query, scopeFilter, scopeOptions } = picker;
  return (
    <div className="flex flex-col gap-2 px-3 pb-2.5">
      <div className="flex h-8 items-center gap-2 rounded-control border border-line-strong bg-ground/60 px-2.5 transition-colors duration-150 focus-within:border-ink/50 focus-within:bg-surface">
        <RiSearchLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
        <input
          ref={picker.searchRef}
          type="text"
          value={query}
          aria-label="Search context policies"
          placeholder="Search policies…"
          onChange={(event) => picker.search(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-compact font-normal text-ink outline-none placeholder:text-ink-soft"
        />
        {query && (
          <button
            type="button"
            onClick={picker.clearSearch}
            className="cursor-pointer rounded px-1 text-micro text-ink-soft hover:text-ink"
          >
            Clear
          </button>
        )}
      </div>

      <div role="group" aria-label="Filter policies by scope" className="flex items-center gap-1.5">
        {scopeOptions.map((option) => {
          const active = scopeFilter === option.id;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              onClick={() => picker.filterByScope(option.id)}
              className={cx(
                "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-md border px-2 text-caption whitespace-nowrap transition-[background-color,border-color,color] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
                active
                  ? "border-ink bg-ink text-surface"
                  : "border-line-strong bg-surface text-ink-soft hover:border-ink/35 hover:bg-ground hover:text-ink",
              )}
            >
              <span>{option.label}</span>
              <span
                className={cx(
                  "text-micro font-normal tabular-nums",
                  active ? "text-surface/75" : "text-ink-soft",
                )}
              >
                {option.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PolicyOption({ policy, attached, onToggle }: { policy: PolicySummary; attached: boolean; onToggle: () => void }) {
  const latest = policy.latest_version ?? policy.versions[policy.versions.length - 1] ?? null;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={attached}
      onClick={onToggle}
      className={cx(
        "flex w-full cursor-pointer items-start gap-2.5 rounded-card px-2.5 py-2 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
        attached ? "bg-ground/80 hover:bg-ground" : "hover:bg-ground/60",
      )}
    >
      <span
        aria-hidden
        className={cx(
          "mt-0.5 grid size-4 shrink-0 place-items-center rounded border transition-colors duration-150",
          attached
            ? "border-ink bg-ink text-surface"
            : "border-line-strong bg-surface",
        )}
      >
        {attached && <RiCheckLine className="size-3" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-compact text-ink">{policy.name}</span>
          <Tag
            tone="outline"
            className="shrink-0 rounded-full px-1.5 py-0"
          >
            {readable(policy.scope)}
          </Tag>
          {latest != null && (
            <span className="shrink-0 text-micro text-ink-soft tabular-nums">
              v{latest}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-caption font-normal text-ink-soft">
          {policy.description.trim() || policy.id}
        </p>
      </div>
    </button>
  );
}

/** The "Attach policy" button and the list it opens. */
export function PolicyPicker({ picker, refs, onChange }: {
  picker: PolicyPickerState;
  refs: PolicyRef[];
  onChange: (refs: PolicyRef[]) => void;
}) {
  const { open, handleOpenChange, available, shownPolicies, remainingCount } = picker;

  const attachedKeys = useMemo(
    () => new Set(refs.map((ref) => `${ref.scope}:${ref.id}`)),
    [refs],
  );

  function togglePolicy(policy: PolicySummary) {
    const key = `${policy.scope}:${policy.id}`;
    if (attachedKeys.has(key)) {
      onChange(refs.filter((entry) => `${entry.scope}:${entry.id}` !== key));
      return;
    }
    onChange([...refs, { scope: policy.scope, id: policy.id, version: null }]);
  }

  return (
    <Popover
      label="Attach context policy"
      placement="bottom end"
      isOpen={open}
      onOpenChange={handleOpenChange}
      className="w-95 overflow-hidden"
      trigger={
        <AriaButton
          className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-card border border-dashed border-line-strong bg-ground/40 px-3 text-compact text-ink-soft outline-none transition-colors duration-150 data-hovered:border-ink/35 data-hovered:bg-ground data-hovered:text-ink data-focus-visible:ring-2 data-focus-visible:ring-ink"
        >
          <RiAddLine aria-hidden className="size-4 shrink-0" />
          <span>Attach policy</span>
        </AriaButton>
      }
    >
      <div className="flex items-start justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="min-w-0">
          <div className="text-compact font-semibold text-ink">Attach context policy</div>
          <p className="mt-0.5 text-caption font-normal text-ink-soft tabular-nums">
            {refs.length} attached · {available.length} available
          </p>
        </div>
        <IconButton icon={RiCloseLine} size="tiny" label="Close policy picker" onPress={() => handleOpenChange(false)} />
      </div>

      <PolicyFilters picker={picker} />

      <div className="max-h-64 overflow-y-auto border-t border-line p-1.5">
        {shownPolicies.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {shownPolicies.map((policy) => {
              const key = `${policy.scope}:${policy.id}`;
              return (
                <PolicyOption
                  key={key}
                  policy={policy}
                  attached={attachedKeys.has(key)}
                  onToggle={() => togglePolicy(policy)}
                />
              );
            })}
            {remainingCount > 0 && (
              <button
                type="button"
                onClick={picker.showMore}
                className="mt-0.5 w-full cursor-pointer rounded-control px-2.5 py-1.5 text-center text-caption text-ink transition-colors duration-150 hover:bg-ink/4 outline-none focus-visible:ring-2 focus-visible:ring-ink"
              >
                Show {Math.min(remainingCount, POLICY_PICKER_PAGE_SIZE)} more ({remainingCount} remaining)
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
            <p className="text-compact font-normal text-ink-soft">No matching policies</p>
            <button
              type="button"
              onClick={picker.clearFilters}
              className="cursor-pointer rounded-md px-2 py-1 text-caption text-ink transition-colors duration-150 hover:bg-ink/4 outline-none focus-visible:ring-2 focus-visible:ring-ink"
            >
              Clear filters
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line px-3.5 py-2.5">
        <span className="text-micro font-normal text-ink-soft">Changes apply immediately</span>
        <Button size="small" variant="secondary" onPress={() => handleOpenChange(false)}>
          Done
        </Button>
      </div>
    </Popover>
  );
}
