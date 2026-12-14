import { useEffect, useMemo, useState } from "react";
import { RiArrowDownSLine, RiSearchLine } from "@remixicon/react";
import { Popover, PopoverTrigger } from "@/components/base/popover/popover";
import { cx } from "@/utils/cx";
import type { ChatModelOption } from "../types";

/** Well-known effort tiers. The type stays open (`string`) because runners
 * advertise their own tiers (e.g. "ultra") that must pass through verbatim. */
export type EffortKey =
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | (string & {});

interface EffortMeta {
  key: string;
  label: string;
  order: number;
}

const EFFORT_CATALOG: Record<string, EffortMeta> = {
  none: { key: "none", label: "None", order: 0 },
  minimal: { key: "minimal", label: "Minimal", order: 1 },
  low: { key: "low", label: "Low", order: 2 },
  medium: { key: "medium", label: "Medium", order: 3 },
  high: { key: "high", label: "High", order: 4 },
  xhigh: { key: "xhigh", label: "xHigh", order: 5 },
  max: { key: "max", label: "Max", order: 6 },
};

/** Fallback stops shown only when a runner advertises no efforts for the
 * active model and no variant tiers can be parsed from model names/ids. */
const DEFAULT_EFFORT_STOPS: EffortMeta[] = [
  EFFORT_CATALOG.low,
  EFFORT_CATALOG.medium,
  EFFORT_CATALOG.high,
  EFFORT_CATALOG.xhigh,
  EFFORT_CATALOG.max,
];

/** Trailing tier tokens are captured broadly (any single word) so
 * non-catalog variants like `-ultra` still become slider stops;
 * `resolveEffortMeta` assigns them ranks after the known tiers. The token
 * must be a single segment (no `-`/`/` inside) so provider prefixes
 * (`provider/model`) and versions (`opus-5-5`) don't false-positive. */
const NAME_EFFORT_RE =
  /^(.*?)(?:\s*\(([\w]+)\)|\s*[·|]\s*([\w]+))\s*$/;
const ID_EFFORT_RE = /[-_]([\w]+)$/;

function normalizeEffortKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\s/\\]/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

/** A name/id-derived tier token only counts when it looks like a tier:
 * a known catalog word, or a single alphabetic word of ≥3 letters that
 * isn't a version fragment. Guards against grouping model families like
 * `claude-opus-5-5` together under a bogus "5" effort. */
function isPlausibleTierToken(raw: string): boolean {
  const key = normalizeEffortKey(raw);
  if (!key) return false;
  if (key in EFFORT_CATALOG) return true;
  return /^[a-z]{3,}$/.test(key);
}

function prettifyEffortValue(value: string): string {
  const words = value
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return words.length ? words.join(" ") : value;
}

/**
 * Resolves any effort string (catalog tier, advertised custom tier, or a
 * stored settings value) to display metadata. Known tiers use the catalog;
 * unknown tiers keep their raw value as the key, sort after known tiers,
 * and preserve relative order via `orderHint`.
 */
function resolveEffortMeta(
  rawValue: string,
  labelHint?: string,
  orderHint?: number
): EffortMeta | null {
  const key = normalizeEffortKey(rawValue);
  if (!key) return null;
  const known = EFFORT_CATALOG[key];
  if (known) {
    return {
      key: known.key,
      label: labelHint?.trim() || known.label,
      order: orderHint ?? known.order,
    };
  }
  return {
    key,
    label: labelHint?.trim() || prettifyEffortValue(key),
    order: orderHint ?? 100,
  };
}

interface ParsedModelVariant {
  baseName: string;
  effort: EffortMeta | null;
  option: ChatModelOption;
}

function parseModelOption(option: ChatModelOption): ParsedModelVariant {
  // Prefer the runner-advertised effort for this exact model, if any.
  const advertised = option.efforts
    ?.map((e) => resolveEffortMeta(e.value, e.label, e.order))
    .filter((e): e is EffortMeta => e !== null)
    .sort((a, b) => a.order - b.order);
  const advertisedEffort =
    advertised && advertised.length > 0 ? advertised[0] : null;

  const nameMatch = option.name.match(NAME_EFFORT_RE);
  if (nameMatch) {
    const rawEffort = nameMatch[2] ?? nameMatch[3] ?? "";
    if (isPlausibleTierToken(rawEffort)) {
      const effort = resolveEffortMeta(rawEffort);
      if (effort) {
        return {
          baseName: nameMatch[1].trim(),
          effort,
          option,
        };
      }
    }
  }

  const idLeaf = option.id.split("/").pop() ?? option.id;
  const idMatch = idLeaf.match(ID_EFFORT_RE);
  if (idMatch) {
    const rawEffort = idMatch[1] ?? "";
    const effort = resolveEffortMeta(rawEffort);
    // Record an id-derived tier only when the token is a known catalog
    // tier, or a plausible tier word corroborated by the display name's
    // last segment. This keeps version/provider suffixes (`opus-5-5`,
    // `gpt-x`, `big-pickle`) from being mistaken for effort variants.
    // Base name stays the full display name (previous ID-tier behavior).
    const tokenKey = normalizeEffortKey(rawEffort);
    const nameSegments = option.name
      .trim()
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const nameEndsWithToken =
      tokenKey !== null &&
      nameSegments[nameSegments.length - 1] === tokenKey;
    const knownTier = tokenKey !== null && tokenKey in EFFORT_CATALOG;
    if (
      effort &&
      (knownTier || (nameEndsWithToken && isPlausibleTierToken(rawEffort)))
    ) {
      return {
        baseName: option.name.trim(),
        effort,
        option,
      };
    }
  }

  return {
    baseName: option.name.trim(),
    effort: advertisedEffort,
    option,
  };
}

interface ModelGroup {
  key: string;
  baseName: string;
  variants: Array<{
    effort: EffortMeta | null;
    option: ChatModelOption;
  }>;
}

function groupModels(models: ChatModelOption[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  const byBase = new Map<string, ModelGroup>();

  for (const option of models) {
    const parsed = parseModelOption(option);
    const groupKey = parsed.baseName.toLowerCase();
    let group = byBase.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        baseName: parsed.baseName,
        variants: [],
      };
      byBase.set(groupKey, group);
      groups.push(group);
    }
    group.variants.push({
      effort: parsed.effort,
      option: parsed.option,
    });
  }

  for (const group of groups) {
    // A lone variant has no slider to feed; drop any heuristically parsed
    // tier (e.g. `big-pickle` → "pickle") so it stays inert. Advertised
    // stops come from `option.efforts` directly and are unaffected.
    if (group.variants.length === 1) {
      group.variants[0].effort = null;
    }
    group.variants.sort((a, b) => (a.effort?.order ?? 99) - (b.effort?.order ?? 99));
  }

  return groups;
}

/** Show the search field once the list is long enough to need it. */
const SEARCH_MIN_GROUPS = 8;

function filterGroups(groups: ModelGroup[], query: string): ModelGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups.filter(
    (g) =>
      g.baseName.toLowerCase().includes(q) ||
      g.variants.some(
        (v) => v.option.id.toLowerCase().includes(q) || v.option.name.toLowerCase().includes(q)
      )
  );
}

export interface ModelSelectorProps {
  currentModel: string | null;
  availableModels: ChatModelOption[];
  thinkingLevel?: string | null;
  onChangeModel: (modelId: string) => void;
  onChangeThinkingLevel?: (level: string) => void;
  disabled?: boolean;
  /** Optional label for an explicit "use default" option (e.g. "Runner default" in settings). */
  defaultLabel?: string;
  onSelectDefault?: () => void;
  loading?: boolean;
  placement?: "top end" | "bottom end" | "bottom start" | "top start";
  triggerVariant?: "pill" | "field";
  triggerClassName?: string;
  "aria-labelledby"?: string;
}

export function ModelSelector({
  currentModel,
  availableModels,
  thinkingLevel,
  onChangeModel,
  onChangeThinkingLevel,
  disabled = false,
  defaultLabel,
  onSelectDefault,
  loading = false,
  placement = "top end",
  triggerVariant = "pill",
  triggerClassName,
  "aria-labelledby": ariaLabelledBy,
}: ModelSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [localEffort, setLocalEffort] = useState<EffortKey>("medium");

  const [query, setQuery] = useState("");

  const groups = useMemo(() => groupModels(availableModels), [availableModels]);
  const showSearch = groups.length >= SEARCH_MIN_GROUPS;
  const visibleGroups = useMemo(
    () => (showSearch ? filterGroups(groups, query) : groups),
    [groups, query, showSearch]
  );

  useEffect(() => {
    if (!isOpen) setQuery("");
  }, [isOpen]);

  const activeModelId = currentModel ?? (defaultLabel ? "" : (availableModels[0]?.id ?? ""));

  const activeSelection = useMemo(() => {
    if (!activeModelId) return null;
    for (const group of groups) {
      for (const variant of group.variants) {
        if (variant.option.id === activeModelId) {
          return { group, variant };
        }
      }
    }
    const lowerActive = activeModelId.toLowerCase();
    for (const group of groups) {
      for (const variant of group.variants) {
        const lowerId = variant.option.id.toLowerCase();
        if (lowerId !== "default" && lowerActive.includes(lowerId)) {
          return { group, variant };
        }
      }
    }
    return null;
  }, [groups, activeModelId]);

  const hasVariantEfforts = useMemo(() => {
    const variants = activeSelection?.group.variants ?? [];
    return variants.length > 1 && variants.every((v) => v.effort !== null);
  }, [activeSelection]);

  // Advertised efforts for the active model win over variant-derived stops;
  // the fixed catalog is only a last-resort fallback.
  const advertisedStops: EffortMeta[] = useMemo(() => {
    const option = activeSelection?.variant?.option;
    if (!option?.efforts || option.efforts.length === 0) return [];
    return option.efforts
      .map((e) => resolveEffortMeta(e.value, e.label, e.order))
      .filter((e): e is EffortMeta => e !== null)
      .sort((a, b) => a.order - b.order);
  }, [activeSelection]);

  const hasAdvertisedEfforts = advertisedStops.length > 0;

  const effortStops: EffortMeta[] = useMemo(() => {
    if (hasAdvertisedEfforts) {
      return advertisedStops;
    }
    if (hasVariantEfforts && activeSelection) {
      return activeSelection.group.variants
        .map((v) => v.effort)
        .filter((e): e is EffortMeta => e !== null);
    }
    return DEFAULT_EFFORT_STOPS;
  }, [hasAdvertisedEfforts, advertisedStops, hasVariantEfforts, activeSelection]);

  const activeEffort: EffortMeta = useMemo(() => {
    if (hasVariantEfforts && !hasAdvertisedEfforts && activeSelection?.variant?.effort) {
      return activeSelection.variant.effort;
    }
    const rawLevel = thinkingLevel ?? localEffort;
    const propMeta = rawLevel ? resolveEffortMeta(rawLevel) : null;
    if (propMeta) {
      // A stored/advertised value that isn't a current stop (e.g. a custom
      // tier from settings) still displays as itself instead of snapping
      // to the first stop.
      return effortStops.find((s) => s.key === propMeta.key) ?? propMeta;
    }
    return effortStops[0] ?? EFFORT_CATALOG.medium;
  }, [
    hasVariantEfforts,
    hasAdvertisedEfforts,
    activeSelection,
    thinkingLevel,
    localEffort,
    effortStops,
  ]);

  const handleSelectGroup = (group: ModelGroup) => {
    if (group.variants.length === 1) {
      onChangeModel(group.variants[0].option.id);
      return;
    }
    const matching =
      group.variants.find((v) => v.effort?.key === activeEffort.key) ??
      group.variants.find((v) => v.effort?.key === "medium") ??
      group.variants[0];
    if (matching) {
      onChangeModel(matching.option.id);
    }
  };

  const handleSelectEffort = (stop: EffortMeta) => {
    if (!hasAdvertisedEfforts && hasVariantEfforts && activeSelection) {
      const matching = activeSelection.group.variants.find(
        (v) => v.effort?.key === stop.key
      );
      if (matching) {
        onChangeModel(matching.option.id);
      }
    }
    setLocalEffort(stop.key);
    onChangeThinkingLevel?.(stop.key);
  };

  if (availableModels.length === 0 && !currentModel && !defaultLabel && !loading) {
    return null;
  }

  const showEffortSection =
    Boolean(onChangeThinkingLevel) ||
    (hasVariantEfforts && activeSelection !== null) ||
    hasAdvertisedEfforts;

  const triggerLabel = activeSelection
    ? activeSelection.group.baseName
    : currentModel
      ? currentModel
      : loading && availableModels.length === 0
        ? "Loading models…"
        : (defaultLabel ?? "Select model");

  const triggerEffortLabel =
    Boolean(thinkingLevel || localEffort) && (showEffortSection || activeSelection)
      ? activeEffort.label
      : null;

  const activeStopIndex = Math.max(
    0,
    effortStops.findIndex((s) => s.key === activeEffort.key)
  );

  return (
    <PopoverTrigger isOpen={isOpen} onOpenChange={setIsOpen}>
      <button
        type="button"
        disabled={disabled || (availableModels.length === 0 && !defaultLabel)}
        aria-label={ariaLabelledBy ? undefined : "Model and thinking level"}
        aria-labelledby={ariaLabelledBy}
        className={cx(
          "inline-flex max-w-52 items-center gap-1 transition-colors cursor-pointer",
          "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
          "disabled:cursor-not-allowed disabled:opacity-50",
          triggerVariant === "field"
            ? "h-8 justify-between gap-1.5 rounded-2lg border border-border-button-default bg-background-primary-default px-2.5 text-body-2-medium text-text-primary shadow-xs hover:border-border-button-hover hover:bg-background-primary-hover"
            : "rounded-full px-2.5 py-1 text-caption-1-medium text-text-secondary hover:bg-background-secondary-default hover:text-text-primary disabled:hover:bg-transparent",
          triggerClassName
        )}
      >
        <span className="truncate">{triggerLabel}</span>
        {triggerEffortLabel && (
          <span className="shrink-0 text-text-tertiary">· {triggerEffortLabel}</span>
        )}
        {availableModels.length > 0 && (
          <RiArrowDownSLine
            aria-hidden
            className={cx(
              "size-3.5 shrink-0 text-foreground-icon-secondary transition-transform duration-150",
              isOpen && "rotate-180"
            )}
          />
        )}
      </button>

      <Popover
        placement={placement}
        offset={8}
        aria-label="Models and effort"
        className="w-72 p-1.5"
        dialogClassName="gap-0 p-1"
      >
        {/* Models section */}
        <div className="px-2 pt-1 pb-1 text-caption-1-medium text-text-tertiary">
          Models
        </div>

        {showSearch && (
          <div className="relative px-1 pb-1.5">
            <RiSearchLine
              aria-hidden
              className="pointer-events-none absolute start-3.5 top-1/2 size-3.5 -translate-y-1/2 text-foreground-icon-secondary"
            />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models…"
              aria-label="Search models"
              className="h-8 w-full rounded-xl border border-border-button-default bg-background-primary-default ps-8 pe-2.5 text-body-medium text-text-primary outline-none placeholder:text-text-tertiary focus:border-border-focus-ring"
            />
          </div>
        )}

        <div
          role="radiogroup"
          aria-label="Model"
          className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
        >
          {defaultLabel && !query.trim() && (
            <button
              type="button"
              role="radio"
              aria-checked={!currentModel}
              onClick={() => {
                onSelectDefault?.();
                setIsOpen(false);
              }}
              className={cx(
                "flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-start text-body-medium transition-colors cursor-pointer",
                "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                !currentModel
                  ? "bg-background-secondary-default text-text-primary"
                  : "text-text-primary hover:bg-background-secondary-default/70"
              )}
            >
              <span className="truncate">{defaultLabel}</span>
              <span
                aria-hidden
                className={cx(
                  "flex size-4 shrink-0 items-center justify-center rounded-full transition-colors",
                  !currentModel
                    ? "bg-accent-500"
                    : "border border-border-button-hover bg-transparent"
                )}
              >
                {!currentModel && (
                  <span className="size-1.5 rounded-full bg-background-primary-default" />
                )}
              </span>
            </button>
          )}
          {visibleGroups.map((group) => {
            const isSelected = activeSelection?.group.key === group.key;
            return (
              <button
                key={group.key}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => handleSelectGroup(group)}
                className={cx(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-start text-body-medium transition-colors cursor-pointer",
                  "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  isSelected
                    ? "bg-background-secondary-default text-text-primary"
                    : "text-text-primary hover:bg-background-secondary-default/70"
                )}
              >
                <span className="truncate">{group.baseName}</span>
                <span
                  aria-hidden
                  className={cx(
                    "flex size-4 shrink-0 items-center justify-center rounded-full transition-colors",
                    isSelected
                      ? "bg-accent-500"
                      : "border border-border-button-hover bg-transparent"
                  )}
                >
                  {isSelected && (
                    <span className="size-1.5 rounded-full bg-background-primary-default" />
                  )}
                </span>
              </button>
            );
          })}
          {visibleGroups.length === 0 && (
            <div className="px-2.5 py-2 text-body-medium text-text-tertiary">
              No models match “{query.trim()}”
            </div>
          )}
        </div>

        {showEffortSection && (
          <>
            {/* Divider */}
            <div className="my-2 border-t border-separator-border" />

            {/* Effort / Thinking level section */}
            <div className="px-2 pb-1.5">
              <div className="flex items-baseline gap-1.5 text-caption-1-medium">
                <span className="text-text-tertiary">Effort</span>
                <span className="text-text-primary">{activeEffort.label}</span>
              </div>

              <div className="mt-2 flex items-center justify-between text-caption-2-medium text-text-tertiary">
                <span>Faster</span>
                <span>Smarter</span>
              </div>

              <div
                role="radiogroup"
                aria-label="Effort"
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const next = effortStops[Math.min(effortStops.length - 1, activeStopIndex + 1)];
                    if (next) handleSelectEffort(next);
                  } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                    e.preventDefault();
                    const prev = effortStops[Math.max(0, activeStopIndex - 1)];
                    if (prev) handleSelectEffort(prev);
                  }
                }}
                className="mt-1.5 grid h-8 items-center rounded-xl bg-background-secondary-default p-1"
                style={{
                  gridTemplateColumns: `repeat(${effortStops.length}, minmax(0, 1fr))`,
                }}
              >
                {effortStops.map((stop) => {
                  const selected = stop.key === activeEffort.key;
                  return (
                    <button
                      key={stop.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={stop.label}
                      title={stop.label}
                      onClick={() => handleSelectEffort(stop)}
                      className={cx(
                        "flex h-full items-center justify-center rounded-lg transition-all cursor-pointer",
                        "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                        selected
                          ? "border border-border-button-default bg-background-primary-default shadow-xs"
                          : "hover:bg-background-secondary-hover/60"
                      )}
                    >
                      {!selected && (
                        <span
                          aria-hidden
                          className="h-2.5 w-0.5 rounded-full bg-border-button-hover"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </Popover>
    </PopoverTrigger>
  );
}
