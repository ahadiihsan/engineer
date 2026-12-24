import { useEffect, useRef, useState } from "react";
import {
  RiAddLine,
  RiArrowLeftLine,
  RiArrowRightSLine,
  RiFlowChart,
  RiFolder3Line,
  RiGlobalLine,
  RiLayoutGridLine,
  RiListCheck,
  RiShieldLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { SearchField } from "@/components/base/search-field/search-field";
import { Spinner } from "@/components/base/spinner/spinner";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { PolicyScope, WorkflowDef, WorkflowSummary } from "../types";
import { PolicyLibraryView } from "../policies/PolicyLibraryView";
import { NewWorkflowDialog } from "./WorkflowDetailsDialog";
import { WorkflowEditor } from "./WorkflowEditor";

interface WorkflowEntry {
  key: string;
  workspaceId: string;
  summary: WorkflowSummary;
  usedIn: string[];
}

interface OpenWorkflow {
  workspaceId: string;
  workflow: WorkflowDef;
  summary?: WorkflowSummary;
}

type ViewMode = "grid" | "list";
type WorkflowFilter = "all" | "global" | "drafts" | `workspace:${string}`;

interface StoredDesignerState {
  filter?: WorkflowFilter;
  view?: ViewMode;
  search?: string;
}

interface StoredOpenWorkflow {
  workspaceId: string;
  scope: PolicyScope;
  id: string;
}

const DESIGNER_STATE_KEY = "engineer.icm.designerState";
const OPEN_WORKFLOW_KEY = "engineer.icm.openWorkflow";

function readDesignerState(): StoredDesignerState {
  try {
    const raw = window.sessionStorage.getItem(DESIGNER_STATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredDesignerState;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readOpenWorkflow(): StoredOpenWorkflow | null {
  try {
    const raw = window.sessionStorage.getItem(OPEN_WORKFLOW_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOpenWorkflow>;
    if (
      typeof parsed?.workspaceId === "string"
      && (parsed.scope === "global" || parsed.scope === "workspace")
      && typeof parsed.id === "string"
    ) {
      return { workspaceId: parsed.workspaceId, scope: parsed.scope, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function saveOpenWorkflow(ref: StoredOpenWorkflow | null) {
  try {
    if (ref) window.sessionStorage.setItem(OPEN_WORKFLOW_KEY, JSON.stringify(ref));
    else window.sessionStorage.removeItem(OPEN_WORKFLOW_KEY);
  } catch {
    // ignore storage errors
  }
}

function WorkflowStatusBadges({ summary }: { summary: WorkflowSummary }) {
  if (!summary.latest_version) {
    return (
      <Chip variant="caption" color="yellow" className="rounded-full px-2.5 py-0.5">
        Draft only
      </Chip>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      {summary.has_draft && (
        <Chip variant="caption" color="yellow" className="rounded-full px-2 py-0.5">
          Draft
        </Chip>
      )}
      <Chip variant="caption" color="lime" className="gap-1.5 rounded-full px-2.5 py-0.5">
        <StatusDot color="green" halo={false} />
        v{summary.latest_version}
      </Chip>
    </div>
  );
}

function WorkflowUsageLabel({ entry, failed }: { entry: WorkflowEntry; failed: boolean }) {
  if (entry.usedIn.length === 1) {
    return (
      <Chip variant="caption" color="soft" className="max-w-full rounded-full px-2.5 py-0.5">
        <span className="truncate">Used in {entry.usedIn[0]}</span>
      </Chip>
    );
  }
  if (entry.usedIn.length > 1) {
    return (
      <Chip
        variant="caption"
        color="soft"
        className="rounded-full px-2.5 py-0.5"
        title={entry.usedIn.join(", ")}
      >
        Used in {entry.usedIn.length} workspaces
      </Chip>
    );
  }
  return (
    <span className="shrink-0 text-caption-1-regular text-text-tertiary">
      {failed && entry.summary.scope === "global" ? "Usage unavailable" : "No runs yet"}
    </span>
  );
}

export function WorkflowDesigner({ workspaceId, workspaces, active, onDirtyChange, discardSignal, onBack }: {
  workspaceId: string; workspaces: WorkspaceSummary[]; active: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  discardSignal?: number;
  onBack?: () => void;
}) {
  const initialState = useRef(readDesignerState()).current;
  const pendingRestore = useRef<StoredOpenWorkflow | null>(readOpenWorkflow());
  const [section, setSection] = useState<"workflows" | "policies">("workflows");
  const [restoring, setRestoring] = useState(() => pendingRestore.current !== null);
  const [open, setOpen] = useState<OpenWorkflow | null>(null);
  const [entries, setEntries] = useState<WorkflowEntry[]>([]);
  const [search, setSearch] = useState(() => typeof initialState.search === "string" ? initialState.search : "");
  const [filter, setFilter] = useState<WorkflowFilter>(() => (
    typeof initialState.filter === "string" ? initialState.filter as WorkflowFilter : "all"
  ));
  const [view, setView] = useState<ViewMode>(() => initialState.view === "list" ? "list" : "grid");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const fade = useScrollFade();
  const inEditor = open !== null;
  const lastDiscardSignal = useRef(discardSignal ?? 0);

  useEffect(() => {
    const next = discardSignal ?? 0;
    if (next === lastDiscardSignal.current) return;
    lastDiscardSignal.current = next;
    saveOpenWorkflow(null);
    setOpen(null);
    onDirtyChange?.(false);
  }, [discardSignal, onDirtyChange]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(DESIGNER_STATE_KEY, JSON.stringify({ filter, view, search }));
    } catch {
      // ignore storage errors
    }
  }, [filter, view, search]);

  useEffect(() => {
    if (!active || inEditor) return;
    let current = true;
    setLoading(true);
    const ids = workspaces.length > 0 ? workspaces.map(({ id }) => id) : ["__global__"];
    Promise.allSettled(ids.map((id) => icmApi.listWorkflows(id, id !== "__global__"))).then((results) => {
      if (!current) return;
      const byKey = new Map<string, WorkflowEntry>();
      const unavailable: string[] = [];

      results.forEach((result, index) => {
        const id = ids[index];
        if (result.status === "rejected") {
          unavailable.push(id === "__global__" ? "Global library" : id);
          return;
        }
        for (const summary of result.value) {
          const key = JSON.stringify([summary.scope, summary.scope === "workspace" ? id : null, summary.id]);
          const entry = byKey.get(key) ?? { key, summary, workspaceId: id, usedIn: [] };
          if (id === workspaceId) entry.workspaceId = id;
          if (id !== "__global__" && summary.run_count) entry.usedIn.push(id);
          byKey.set(key, entry);
        }
      });

      const list = [...byKey.values()].sort((a, b) => a.summary.name.localeCompare(b.summary.name));
      setEntries(list);
      setFailed(unavailable);
      setLoading(false);

      const target = pendingRestore.current;
      if (target && ids.length > 0) {
        pendingRestore.current = null;
        const match = list.find((entry) => (
          entry.summary.scope === target.scope
          && entry.summary.id === target.id
          && (target.scope === "global" || entry.workspaceId === target.workspaceId)
        ));
        if (match) {
          void openWorkflow(match).finally(() => setRestoring(false));
        } else {
          saveOpenWorkflow(null);
          setRestoring(false);
        }
      }
    });
    return () => { current = false; };
  }, [workspaces, workspaceId, active, inEditor, revision]);

  async function openWorkflow({ key, workspaceId: owner, summary }: WorkflowEntry) {
    if (opening) return;
    setOpening(key);
    setError("");
    try {
      const workflow = summary.has_draft
        ? await icmApi.getWorkflowDraft(owner, summary.scope, summary.id)
        : await icmApi.getWorkflowVersion(owner, summary.scope, summary.id, summary.latest_version!);
      saveOpenWorkflow({ workspaceId: owner, scope: summary.scope, id: summary.id });
      setOpen({ workspaceId: owner, workflow, summary });
    } catch (err) {
      saveOpenWorkflow(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(null);
    }
  }

  if (restoring && !open) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center bg-background-full">
        <Spinner size="md" aria-label="Opening workflow" />
      </div>
    );
  }

  if (open) {
    return (
      <WorkflowEditor
        workspaceId={open.workspaceId}
        initialWorkflow={open.workflow}
        summary={open.summary}
        onDirtyChange={onDirtyChange}
        onBack={() => {
          saveOpenWorkflow(null);
          setOpen(null);
        }}
      />
    );
  }

  const filterOptions: Array<{ id: WorkflowFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "global", label: "Global" },
    ...workspaces.map(({ id }) => ({ id: `workspace:${id}` as const, label: id })),
    { id: "drafts", label: "Drafts" },
  ];

  const activeFilter: WorkflowFilter = filterOptions.some((option) => option.id === filter) ? filter : "all";
  const term = search.trim().toLocaleLowerCase();
  const visible = entries.filter((entry) => {
    const { summary, workspaceId: owner, usedIn } = entry;
    if (activeFilter === "global" && summary.scope !== "global") return false;
    if (activeFilter === "drafts" && !summary.has_draft) return false;
    if (activeFilter.startsWith("workspace:")) {
      const target = activeFilter.slice("workspace:".length);
      if (summary.scope !== "workspace" || owner !== target) return false;
    }
    if (!term) return true;
    return [summary.name, summary.description, summary.id, summary.scope, ...(summary.scope === "workspace" ? [owner] : []), ...usedIn]
      .some((value) => value.toLocaleLowerCase().includes(term));
  });

  const hasFilters = term !== "" || activeFilter !== "all";

  const designerNavBar = (
    <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-separator-border bg-background-primary-default px-3 py-2.5 sm:px-4">
      <div className="flex items-center gap-2.5">
        {onBack && (
          <>
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiArrowLeftLine}
              className="h-10 rounded-lg px-2.5 text-body-2-medium"
              onClick={onBack}
            >
              Runs
            </Button>
            <span aria-hidden className="h-6 border-s border-separator-border" />
          </>
        )}
        <ButtonGroup size="small" aria-label="Workflow Designer sections">
          <ButtonGroupItem
            size="small"
            selected={section === "workflows"}
            leadingIcon={RiFlowChart}
            onClick={() => setSection("workflows")}
          >
            Workflows
          </ButtonGroupItem>
          <ButtonGroupItem
            size="small"
            selected={section === "policies"}
            leadingIcon={RiShieldLine}
            onClick={() => setSection("policies")}
          >
            Context Policies
          </ButtonGroupItem>
        </ButtonGroup>
      </div>
    </div>
  );

  if (section === "policies") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {designerNavBar}
        <PolicyLibraryView key={workspaceId || "__global__"} workspaceId={workspaceId} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {designerNavBar}
      <div className="relative flex min-h-0 flex-1 bg-background-full">
        <section aria-labelledby="workflow-list-title" onScroll={fade.onScroll} className="w-full overflow-y-auto">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6 lg:p-8">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2.5">
                  <h2 id="workflow-list-title" className="text-title-1-semibold text-text-primary">
                    Workflows
                  </h2>
                  {!loading && entries.length > 0 && (
                    <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-background-tertiary-default px-2 text-caption-1-semibold text-text-secondary tabular-nums">
                      {entries.length}
                    </span>
                  )}
                </div>
                <p className="text-body-regular text-text-secondary">
                  Automated engineering workflows and review playbooks
                </p>
              </div>
              <Button
                leadingIcon={RiAddLine}
                disabled={!!opening}
                onClick={() => setCreating(true)}
              >
                New workflow
              </Button>
            </header>

          {error && <ErrorNotice message={error} />}
          {!!failed.length && (
            <div className="flex flex-wrap items-center gap-3">
              <ErrorNotice message={`Could not load workflows or usage for ${failed.join(", ")}.`} />
              <Button size="small" variant="secondary" disabled={loading} onClick={() => setRevision((value) => value + 1)}>
                Retry
              </Button>
            </div>
          )}

          {!!entries.length && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div role="group" aria-label="Filter workflows" className="flex flex-wrap items-center gap-2">
                {filterOptions.map((option) => {
                  const selected = activeFilter === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setFilter(option.id)}
                      className={cx(
                        "inline-flex h-8 cursor-pointer items-center justify-center rounded-lg border px-3 text-body-2-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150 ease",
                        "outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-border-focus-ring",
                        selected
                          ? "border-text-primary bg-text-primary text-background-primary-default"
                          : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-primary-hover hover:text-text-primary",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <SearchField
                  aria-label="Search workflows"
                  size="small"
                  shape="rounded"
                  placeholder="Search workflows..."
                  value={search}
                  onChange={setSearch}
                  className="sm:w-64"
                  fieldClassName="border border-border-button-default bg-background-primary-default ring-1"
                />
                <ButtonGroup size="small" aria-label="View mode" className="shrink-0">
                  <ButtonGroupItem
                    iconOnly
                    leadingIcon={RiLayoutGridLine}
                    selected={view === "grid"}
                    aria-label="Grid view"
                    onClick={() => setView("grid")}
                  />
                  <ButtonGroupItem
                    iconOnly
                    leadingIcon={RiListCheck}
                    selected={view === "list"}
                    aria-label="List view"
                    onClick={() => setView("list")}
                  />
                </ButtonGroup>
              </div>
            </div>
          )}

          {loading && !entries.length ? (
            <div className="grid place-items-center py-16">
              <Spinner size="md" aria-label="Loading workflows" />
            </div>
          ) : visible.length ? (
            view === "grid" ? (
              <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {visible.map((entry) => {
                  const isOpening = opening === entry.key;
                  const isGlobal = entry.summary.scope === "global";
                  const ScopeIcon = isGlobal ? RiGlobalLine : RiFolder3Line;
                  return (
                    <li key={entry.key} className="flex">
                      <button
                        type="button"
                        disabled={!!opening}
                        onClick={() => void openWorkflow(entry)}
                        className={cx(
                          "group flex h-full w-full cursor-pointer flex-col rounded-2xl border border-separator-border bg-background-primary-default p-5 text-start shadow-2xs",
                          "transition-[border-color,box-shadow,background-color] duration-150 ease",
                          "hover:border-border-button-hover hover:shadow-xs",
                          "outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-border-focus-ring",
                          "disabled:cursor-wait",
                          opening && !isOpening && "opacity-70",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-background-secondary-default text-foreground-icon-secondary transition-colors duration-150 group-hover:bg-background-tertiary-default group-hover:text-foreground-icon-primary">
                            {isOpening
                              ? <Spinner size="sm" aria-label="Opening workflow" />
                              : <RiFlowChart aria-hidden className="size-5" />}
                          </div>
                          <WorkflowStatusBadges summary={entry.summary} />
                        </div>

                        <div className="mt-4 flex flex-1 flex-col gap-1.5">
                          <h3 className="text-headline-semibold text-text-primary">
                            {entry.summary.name}
                          </h3>
                          <p className={cx(
                            "line-clamp-2 text-body-regular",
                            entry.summary.description ? "text-text-secondary" : "text-text-tertiary",
                          )}>
                            {entry.summary.description || "No description added"}
                          </p>
                        </div>

                        <div className="mt-5 flex items-center justify-between gap-3 border-t border-separator-border pt-3.5">
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-caption-1-medium text-text-secondary">
                            <ScopeIcon aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                            <span className="truncate">{isGlobal ? "Global" : entry.workspaceId}</span>
                          </span>
                          <div className="min-w-0">
                            <WorkflowUsageLabel entry={entry} failed={failed.length > 0} />
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <Table
                aria-label="Workflows"
                size="md"
                containerClassName="rounded-2xl border border-separator-border bg-background-primary-default"
              >
                <TableHeader>
                  <TableColumn isRowHeader className="w-1/2">Workflow</TableColumn>
                  <TableColumn>Scope</TableColumn>
                  <TableColumn>Used in</TableColumn>
                  <TableColumn>Version</TableColumn>
                  <TableColumn aria-label="Open workflow" />
                </TableHeader>
                <TableBody items={visible}>
                  {(entry) => {
                    const isGlobal = entry.summary.scope === "global";
                    const ScopeIcon = isGlobal ? RiGlobalLine : RiFolder3Line;
                    return (
                      <TableRow id={entry.key} onAction={() => void openWorkflow(entry)} className="cursor-pointer">
                        <TableCell>
                          <div className="flex items-center gap-3 py-2">
                            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-background-secondary-default text-foreground-icon-secondary">
                              <RiFlowChart aria-hidden className="size-5" />
                            </div>
                            <div className="min-w-0">
                              <span className="block text-body-2-semibold text-text-primary">{entry.summary.name}</span>
                              <span className={cx(
                                "line-clamp-1 text-caption-1-regular",
                                entry.summary.description ? "text-text-secondary" : "text-text-tertiary",
                              )}>
                                {entry.summary.description || "No description added"}
                              </span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1.5 text-body-2-regular text-text-secondary">
                            <ScopeIcon aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                            {isGlobal ? "Global" : entry.workspaceId}
                          </span>
                        </TableCell>
                        <TableCell>
                          <WorkflowUsageLabel entry={entry} failed={failed.length > 0} />
                        </TableCell>
                        <TableCell>
                          <WorkflowStatusBadges summary={entry.summary} />
                        </TableCell>
                        <TableCell>
                          {opening === entry.key
                            ? <Spinner size="sm" aria-label="Opening workflow" />
                            : <RiArrowRightSLine aria-hidden className="size-5 text-foreground-icon-secondary rtl:rotate-180" />}
                        </TableCell>
                      </TableRow>
                    );
                  }}
                </TableBody>
              </Table>
            )
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-separator-border bg-background-primary-default px-6 py-16 text-center">
              <div className="grid size-11 place-items-center rounded-xl bg-background-secondary-default text-foreground-icon-secondary">
                <RiFlowChart aria-hidden className="size-5" />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-headline-medium text-text-primary">
                  {hasFilters ? "No matching workflows" : failed.length ? "No workflows loaded" : "No workflows yet"}
                </p>
                <p className="text-body-2-regular text-text-secondary">
                  {hasFilters
                    ? "Try adjusting your search or filter."
                    : failed.length
                      ? "Check the error above and retry loading."
                      : "Create a workflow from scratch or start from a template."}
                </p>
              </div>
              {hasFilters ? (
                <Button size="small" variant="secondary" onClick={() => { setSearch(""); setFilter("all"); }}>
                  Clear filters
                </Button>
              ) : !failed.length && (
                <Button size="small" leadingIcon={RiAddLine} disabled={!workspaces.length} onClick={() => setCreating(true)}>
                  New workflow
                </Button>
              )}
            </div>
          )}
        </div>
      </section>
      <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
      {creating && (
        <NewWorkflowDialog
          workspaces={workspaces}
          defaultWorkspaceId={workspaceId}
          onClose={() => setCreating(false)}
          onCreate={(owner, workflow) => {
            setCreating(false);
            saveOpenWorkflow({ workspaceId: owner, scope: workflow.scope, id: workflow.id });
            setOpen({ workspaceId: owner, workflow });
          }}
        />
      )}
      </div>
    </div>
  );
}
