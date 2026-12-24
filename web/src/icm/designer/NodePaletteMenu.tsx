import { useEffect, useMemo, useRef, useState } from "react";
import { RiAddLine, RiArrowRightSLine, RiSearchLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { CloseButton } from "@/components/base/buttons/close-button";
import { cx } from "@/utils/cx";
import type { NodeKind } from "../types";
import { KindIcon, kindTileClass, nodeLabels } from "./CustomNodes";

interface PaletteItem {
  type: NodeKind["type"];
  description: string;
  keywords: string;
}

const paletteGroups: Array<{ label: string; items: PaletteItem[] }> = [
  {
    label: "Steps",
    items: [
      {
        type: "task",
        description: "Human, agent, or automated step",
        keywords: "work task agent human automation cognitive execution",
      },
      {
        type: "approval",
        description: "Pause for human review or sign-off",
        keywords: "gate review approve signoff human check",
      },
    ],
  },
  {
    label: "Flow control",
    items: [
      {
        type: "start",
        description: "Entry point where a run begins",
        keywords: "begin entry trigger initial",
      },
      {
        type: "decision",
        description: "Route to one branch by condition",
        keywords: "if branch route condition switch",
      },
      {
        type: "split",
        description: "Fan out into parallel branches",
        keywords: "fork parallel concurrent fanout",
      },
      {
        type: "join",
        description: "Wait for parallel branches to finish",
        keywords: "merge wait sync quorum all",
      },
      {
        type: "end",
        description: "Finish this workflow path",
        keywords: "stop finish complete done terminal",
      },
    ],
  },
];

export function NodePaletteMenu({
  busy,
  hasStart,
  title,
  subtitle,
  onSelect,
  onClose,
  className,
}: {
  busy: boolean;
  hasStart: boolean;
  title: string;
  subtitle?: string;
  onSelect: (type: NodeKind["type"]) => void;
  onClose: () => void;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const normalized = query.trim().toLocaleLowerCase();

  const filteredGroups = useMemo(() => {
    return paletteGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (!normalized) return true;
          const haystack = `${nodeLabels[item.type]} ${item.type} ${item.description} ${item.keywords}`.toLocaleLowerCase();
          return haystack.includes(normalized);
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [normalized]);

  const enabledTypes = useMemo(() => {
    return filteredGroups.flatMap((group) => (
      group.items
        .filter((item) => !(busy || (item.type === "start" && hasStart)))
        .map((item) => item.type)
    ));
  }, [filteredGroups, busy, hasStart]);

  const safeActiveIndex = enabledTypes.length > 0
    ? Math.min(activeIndex, enabledTypes.length - 1)
    : -1;
  const activeType = safeActiveIndex >= 0 ? enabledTypes[safeActiveIndex] : null;

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (target.closest("[data-palette-trigger='true']")) return;
      onClose();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (enabledTypes.length > 0) {
        setActiveIndex((prev) => (prev + 1) % enabledTypes.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (enabledTypes.length > 0) {
        setActiveIndex((prev) => (prev - 1 + enabledTypes.length) % enabledTypes.length);
      }
    } else if (event.key === "Enter" && activeType) {
      event.preventDefault();
      onSelect(activeType);
    }
  }

  return (
    <div
      ref={rootRef}
      id="workflow-node-palette"
      role="dialog"
      aria-label={title}
      className={cx(
        "flex w-[320px] flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-xl",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-body-2-semibold text-text-primary">{title}</span>
          </div>
          {subtitle && (
            <p className="mt-0.5 truncate text-caption-1-regular text-text-secondary">{subtitle}</p>
          )}
        </div>
        <CloseButton size="2xs" aria-label="Close add node menu" onClick={onClose} />
      </div>

      <div className="px-3 pb-2.5">
        <div className="flex h-8 items-center gap-2 rounded-lg border border-border-button-default bg-background-secondary-default/60 px-2.5 transition-colors duration-150 focus-within:border-border-button-active focus-within:bg-background-primary-default">
          <RiSearchLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            aria-label="Filter node types"
            placeholder="Search node types…"
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
            className="min-w-0 flex-1 bg-transparent text-body-2-regular text-text-primary outline-none placeholder:text-text-tertiary"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                searchRef.current?.focus();
              }}
              className="cursor-pointer rounded px-1 text-caption-2-medium text-text-tertiary hover:text-text-primary"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="flex max-h-[min(460px,calc(100vh-220px))] flex-col gap-2 overflow-y-auto border-t border-separator-border px-2 py-2">
        {filteredGroups.length > 0 ? filteredGroups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <span className="px-2 pb-1 text-caption-2-semibold uppercase tracking-wide text-text-tertiary">
              {group.label}
            </span>
            {group.items.map((item) => {
              const isExistingStart = item.type === "start" && hasStart;
              const disabled = busy || isExistingStart;
              const enabledIdx = enabledTypes.indexOf(item.type);
              const isActive = !disabled && item.type === activeType;
              return (
                <button
                  key={item.type}
                  type="button"
                  disabled={disabled}
                  title={isExistingStart ? "Only one Start node is allowed per workflow" : undefined}
                  onMouseEnter={() => { if (!disabled && enabledIdx >= 0) setActiveIndex(enabledIdx); }}
                  onClick={() => onSelect(item.type)}
                  className={cx(
                    "group/item flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 text-start transition-colors duration-150",
                    "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                    isActive ? "bg-background-secondary-default" : "hover:bg-background-secondary-default",
                  )}
                >
                  <span
                    aria-hidden
                    className={cx("grid size-8 shrink-0 place-items-center rounded-lg", kindTileClass(item.type, "cognitive"))}
                  >
                    <KindIcon kind={item.type} profile="cognitive" className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-body-2-semibold text-text-primary">
                        {nodeLabels[item.type]}
                      </span>
                      {isExistingStart && (
                        <Chip variant="caption" color="neutral" className="rounded-full px-1.5 py-0">
                          Added
                        </Chip>
                      )}
                    </div>
                    <span className="truncate text-caption-1-regular text-text-secondary">
                      {item.description}
                    </span>
                  </div>
                  {!disabled && (
                    <RiArrowRightSLine
                      aria-hidden
                      className={cx(
                        "size-4 shrink-0 text-foreground-icon-tertiary transition-opacity duration-150",
                        isActive ? "opacity-100" : "opacity-0 group-hover/item:opacity-100",
                      )}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )) : (
          <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
            <RiAddLine aria-hidden className="size-5 text-foreground-icon-tertiary" />
            <p className="text-body-2-medium text-text-primary">No matching node types</p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                searchRef.current?.focus();
              }}
              className="cursor-pointer text-caption-1-medium text-accent-600 hover:underline"
            >
              Clear search
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-separator-border bg-background-secondary-default/55 px-3 py-1.5 text-caption-2-regular text-text-tertiary">
        <span>↑↓ move · ↵ add</span>
        <span>Esc close</span>
      </div>
    </div>
  );
}
