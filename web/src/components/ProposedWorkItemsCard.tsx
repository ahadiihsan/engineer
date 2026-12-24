import { useState } from "react";
import { RiCheckLine, RiExternalLinkLine, RiSparklingLine, RiBugLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";
import { TagInput, normalizeTags } from "./TagInput";
import type { ProposedWorkItem, WorkItemSummary } from "../types";

interface EditableProposedItem extends ProposedWorkItem {
  selected: boolean;
  mode: "draft" | "brief";
  tags: string[];
}

function unwrapToolInput(input: unknown): Record<string, unknown> | null {
  let current: unknown = input;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof current === "string") {
      try {
        current = JSON.parse(current);
      } catch {
        return null;
      }
      continue;
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return null;
    const record = current as Record<string, unknown>;
    if ("items" in record) return record;
    if ("arguments" in record && record.arguments != null) {
      current = record.arguments;
      continue;
    }
    if ("rawInput" in record && record.rawInput != null) {
      current = record.rawInput;
      continue;
    }
    if ("input" in record && record.input != null) {
      current = record.input;
      continue;
    }
    if (Array.isArray(record.content)) {
      const textEntry = record.content.find(
        (c): c is { text: string } =>
          Boolean(c) && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string",
      );
      if (textEntry) {
        current = textEntry.text;
        continue;
      }
    }
    return record;
  }
  return current && typeof current === "object" && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : null;
}

export function parseProposedWorkItems(input: unknown): {
  sourceSummary?: string;
  items: ProposedWorkItem[];
} | null {
  const obj = unwrapToolInput(input);
  if (!obj) return null;
  if (!Array.isArray(obj.items) || obj.items.length === 0) return null;
  const items: ProposedWorkItem[] = [];
  for (const raw of obj.items) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    const title = typeof r.title === "string" ? r.title.trim() : "";
    const description = typeof r.description === "string" ? r.description.trim() : "";
    const kind =
      typeof r.kind === "string" && r.kind.trim().toUpperCase() === "ISSUE" ? "ISSUE" : "FEATURE";
    if (!id || !title || !description) continue;
    items.push({
      id,
      kind,
      title,
      description,
      tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [],
      depends_on: Array.isArray(r.depends_on)
        ? r.depends_on.filter((t): t is string => typeof t === "string")
        : [],
      suggested_mode: r.suggested_mode === "brief" ? "brief" : "draft",
    });
  }
  if (items.length === 0) return null;
  return {
    sourceSummary: typeof obj.source_summary === "string" ? obj.source_summary : undefined,
    items,
  };
}

const CREATED_ITEMS_STORAGE_KEY = "engineer.proposedWorkItems.created";
const createdItemsMemoryCache = new Map<string, WorkItemSummary[]>();

function makeCreatedKey(workspace: string, sessionId?: string, callId?: string): string | null {
  if (!callId) return null;
  return JSON.stringify([workspace, sessionId ?? "", callId]);
}

function readCreatedItemsMap(): Record<string, WorkItemSummary[]> {
  try {
    const raw = window.localStorage.getItem(CREATED_ITEMS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, WorkItemSummary[]>)
      : {};
  } catch {
    return {};
  }
}

function loadCreatedItems(key: string | null): WorkItemSummary[] | null {
  if (!key) return null;
  const cached = createdItemsMemoryCache.get(key);
  if (cached) return cached;
  const stored = readCreatedItemsMap()[key];
  if (Array.isArray(stored) && stored.length > 0) {
    createdItemsMemoryCache.set(key, stored);
    return stored;
  }
  return null;
}

function saveCreatedItems(key: string | null, items: WorkItemSummary[]): void {
  if (!key || items.length === 0) return;
  createdItemsMemoryCache.set(key, items);
  try {
    const map = readCreatedItemsMap();
    map[key] = items;
    window.localStorage.setItem(CREATED_ITEMS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors; in-memory cache still preserves session state.
  }
}

export function ProposedWorkItemsCard({
  workspace,
  sessionId,
  callId,
  sourceSummary,
  initialItems,
  existingTags = [],
  onCreated,
  onSelectWorkItem,
}: {
  workspace: string;
  sessionId?: string;
  callId?: string;
  sourceSummary?: string;
  initialItems: ProposedWorkItem[];
  existingTags?: string[];
  onCreated?: (created: WorkItemSummary[]) => void;
  onSelectWorkItem?: (itemId: string, workspaceId: string) => void;
}) {
  const createdKey = makeCreatedKey(workspace, sessionId, callId);
  const [rows, setRows] = useState<EditableProposedItem[]>(() =>
    initialItems.map((item) => ({
      ...item,
      selected: true,
      mode: item.suggested_mode === "brief" ? "brief" : "draft",
      tags: normalizeTags(item.tags ?? []),
    })),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [createdItems, setCreatedItems] = useState<WorkItemSummary[] | null>(() =>
    loadCreatedItems(createdKey),
  );

  const selectedRows = rows.filter((r) => r.selected);

  const updateRow = (idx: number, patch: Partial<EditableProposedItem>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const applyModeToAll = (mode: "draft" | "brief") => {
    setRows((prev) => prev.map((r) => (r.selected ? { ...r, mode } : r)));
  };

  const handleConfirm = async () => {
    if (selectedRows.length === 0 || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/work-items/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: selectedRows.map((r) => ({
            id: r.id.trim(),
            title: r.title.trim(),
            type: r.kind,
            description: r.description,
            draft: r.mode === "draft",
            tags: normalizeTags(r.tags),
          })),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not create proposed work items.");
      }
      const created = (await res.json()) as WorkItemSummary[];
      saveCreatedItems(createdKey, created);
      setCreatedItems(created);
      onCreated?.(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create proposed work items.");
    } finally {
      setSubmitting(false);
    }
  };

  if (createdItems) {
    return (
      <div className="rounded-2xl border border-border-button-default bg-background-primary-default p-4">
        <div className="flex items-center gap-2 text-body-medium text-text-primary">
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-status-lime-background text-status-lime-text">
            <RiCheckLine aria-hidden className="size-3.5" />
          </span>
          <span>
            Created {createdItems.length} work {createdItems.length === 1 ? "item" : "items"}
            {sourceSummary ? ` from ${sourceSummary}` : ""}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {createdItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectWorkItem?.(item.id, workspace)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-button-default bg-background-secondary-default px-2.5 py-1.5 text-caption-1-medium text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <span className="font-mono text-text-secondary">{item.id}</span>
              <span className="max-w-48 truncate">{item.title}</span>
              <Chip variant="caption" color={item.draft ? "neutral" : "blue"}>
                {item.draft ? "Draft" : item.stage}
              </Chip>
              <RiExternalLinkLine aria-hidden className="size-3 text-foreground-icon-tertiary" />
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border-button-default bg-background-primary-default">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-body-medium text-text-primary">
            Proposed work items ({selectedRows.length}/{rows.length} selected)
          </span>
          {sourceSummary && (
            <span className="truncate text-caption-1-regular text-text-secondary">
              Source: {sourceSummary}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-caption-2-medium text-text-tertiary">Set selected to:</span>
          <Button variant="secondary" size="small" disabled={submitting} onClick={() => applyModeToAll("draft")}>
            Draft
          </Button>
          <Button variant="secondary" size="small" disabled={submitting} onClick={() => applyModeToAll("brief")}>
            Brief
          </Button>
        </div>
      </div>

      <div className="flex flex-col divide-y divide-separator-border">
        {rows.map((row, idx) => (
          <div
            key={`${row.id}-${idx}`}
            className={cx(
              "flex flex-col gap-2.5 px-4 py-3 transition-colors duration-150",
              !row.selected && "opacity-55",
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="checkbox"
                checked={row.selected}
                disabled={submitting}
                onChange={(e) => updateRow(idx, { selected: e.target.checked })}
                aria-label={`Include ${row.id}`}
                className="size-4 rounded border-border-button-default accent-accent-600"
              />
              <Chip
                variant="caption"
                color={row.kind === "FEATURE" ? "blue" : "neutral"}
                className="gap-1 font-mono"
              >
                {row.kind === "FEATURE" ? (
                  <RiSparklingLine aria-hidden className="size-3" />
                ) : (
                  <RiBugLine aria-hidden className="size-3" />
                )}
                {row.kind}
              </Chip>
              <input
                type="text"
                value={row.id}
                disabled={submitting || !row.selected}
                onChange={(e) => updateRow(idx, { id: e.target.value })}
                aria-label={`Work item ID for item ${idx + 1}`}
                className="w-28 rounded-md border border-border-button-default bg-background-secondary-default px-2 py-0.5 font-mono text-caption-1-medium text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              />
              <input
                type="text"
                value={row.title}
                disabled={submitting || !row.selected}
                onChange={(e) => updateRow(idx, { title: e.target.value })}
                aria-label={`Title for ${row.id}`}
                className="min-w-44 flex-1 rounded-md border border-border-button-default bg-background-secondary-default px-2 py-0.5 text-body-2-medium text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              />
              <SegmentedControl
                aria-label={`Destination for ${row.id}`}
                selectedKeys={[row.mode]}
                onSelectionChange={(keys) => {
                  const first = Array.from(keys)[0];
                  if (first === "draft" || first === "brief") updateRow(idx, { mode: first });
                }}
              >
                <SegmentedControlItem id="draft">Draft</SegmentedControlItem>
                <SegmentedControlItem id="brief">Brief</SegmentedControlItem>
              </SegmentedControl>
            </div>

            <p className="line-clamp-2 ps-6 text-caption-1-regular text-text-secondary">
              {row.description}
            </p>

            <div className="flex flex-wrap items-center gap-2 ps-6">
              <TagInput
                tags={row.tags}
                onChange={(tags) => updateRow(idx, { tags })}
                suggestions={existingTags}
                placeholder="Add tags…"
                compact
                disabled={submitting || !row.selected}
                className="min-w-52 flex-1"
              />
              {row.depends_on && row.depends_on.length > 0 && (
                <span className="text-caption-2-regular text-text-tertiary">
                  Depends on: {row.depends_on.join(", ")}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-separator-border px-4 py-3">
        <div className="min-w-0">
          {error ? (
            <p role="alert" className="text-caption-1-regular text-text-error-primary">
              {error}
            </p>
          ) : (
            <span className="text-caption-1-regular text-text-tertiary">
              Nothing is written to disk until you confirm.
            </span>
          )}
        </div>
        <Button
          variant="primary"
          size="small"
          disabled={submitting || selectedRows.length === 0}
          onClick={() => void handleConfirm()}
        >
          {submitting
            ? "Creating…"
            : `Create ${selectedRows.length} selected`}
        </Button>
      </div>
    </div>
  );
}
