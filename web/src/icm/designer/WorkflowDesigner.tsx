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
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { PolicyScope, WorkflowDef, WorkflowSummary } from "../types";
import { PolicyLibraryView } from "../policies/PolicyLibraryView";
import { NewWorkflowDialog } from "./WorkflowDetailsDialog";
import { WorkflowEditor } from "./WorkflowEditor";
import { Button } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Spinner } from "@/ds/Spinner";
import { StatusMark } from "@/ds/Status";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/ds/Table";
import { Tag } from "@/ds/Tag";
import { SearchField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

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
      <Tag tone="strong" className="rounded-full px-2.5 py-0.5">
        Draft only
      </Tag>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      {summary.has_draft && (
        <Tag tone="strong" className="rounded-full px-2 py-0.5">
          Draft
        </Tag>
      )}
      <Tag className="gap-1.5 rounded-full px-2.5 py-0.5">
        <StatusMark state="done" />
        v{summary.latest_version}
      </Tag>
    </div>
  );
}

function WorkflowUsageLabel({ entry, failed }: { entry: WorkflowEntry; failed: boolean }) {
  if (entry.usedIn.length === 1) {
    return (
      <Tag className="max-w-full rounded-full px-2.5 py-0.5">
        <span className="truncate">Used in {entry.usedIn[0]}</span>
      </Tag>
    );
  }
  if (entry.usedIn.length > 1) {
    return (
      <Tag
        className="rounded-full px-2.5 py-0.5"
        title={entry.usedIn.join(", ")}
      >
        Used in {entry.usedIn.length} workspaces
      </Tag>
    );
  }
  return (
    <span className="shrink-0 text-caption font-normal text-ink-soft">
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
      <div className="grid min-h-0 flex-1 place-items-center bg-ground">
        <Spinner size="medium" label="Opening workflow" />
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
    <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-3 py-2.5 sm:px-4">
      <div className="flex items-center gap-2.5">
        {onBack && (
          <>
            <Button
              variant="secondary"
              size="small"
              icon={RiArrowLeftLine}
              className="h-10 rounded-control px-2.5 text-compact"
              onPress={onBack}
            >
              Runs
            </Button>
            <span aria-hidden className="h-6 border-s border-line" />
          </>
        )}
        <ButtonGroup label="Workflow Designer sections">
          <GroupButton
            isSelected={section === "workflows"}
            icon={RiFlowChart}
            onPress={() => setSection("workflows")}
          >
            Workflows
          </GroupButton>
          <GroupButton
            isSelected={section === "policies"}
            icon={RiShieldLine}
            onPress={() => setSection("policies")}
          >
            Context Policies
          </GroupButton>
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
      <div className="relative flex min-h-0 flex-1 bg-ground">
        <section aria-labelledby="workflow-list-title" onScroll={fade.onScroll} className="w-full overflow-y-auto">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6 lg:p-8">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2.5">
                  <h2 id="workflow-list-title" className="text-display text-ink">
                    Workflows
                  </h2>
                  {!loading && entries.length > 0 && (
                    <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-ink/6 px-2 text-caption font-semibold text-ink-soft tabular-nums">
                      {entries.length}
                    </span>
                  )}
                </div>
                <p className="text-body text-ink-soft">
                  Automated engineering workflows and review playbooks
                </p>
              </div>
              <Button
                variant="primary"
                icon={RiAddLine}
                isDisabled={!!opening}
                onPress={() => setCreating(true)}
              >
                New workflow
              </Button>
            </header>

          {error && <ErrorNotice message={error} />}
          {!!failed.length && (
            <div className="flex flex-wrap items-center gap-3">
              <ErrorNotice message={`Could not load workflows or usage for ${failed.join(", ")}.`} />
              <Button size="small" variant="secondary" isDisabled={loading} onPress={() => setRevision((value) => value + 1)}>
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
                        "inline-flex h-8 cursor-pointer items-center justify-center rounded-control border px-3 text-compact whitespace-nowrap transition-[background-color,border-color,color] duration-150 ease",
                        "outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ink",
                        selected
                          ? "border-ink bg-ink text-surface"
                          : "border-line-strong bg-surface text-ink-soft hover:border-ink/35 hover:bg-ground hover:text-ink",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <SearchField
                  label="Search workflows"
                  size="small"
                  placeholder="Search workflows..."
                  value={search}
                  onChange={setSearch}
                  className="sm:w-64"
                />
                <ButtonGroup label="View mode" className="shrink-0">
                  <GroupButton
                    icon={RiLayoutGridLine}
                    isSelected={view === "grid"}
                    label="Grid view"
                    onPress={() => setView("grid")}
                  />
                  <GroupButton
                    icon={RiListCheck}
                    isSelected={view === "list"}
                    label="List view"
                    onPress={() => setView("list")}
                  />
                </ButtonGroup>
              </div>
            </div>
          )}

          {loading && !entries.length ? (
            <div className="grid place-items-center py-16">
              <Spinner size="medium" label="Loading workflows" />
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
                          "group flex h-full w-full cursor-pointer flex-col rounded-panel border border-line bg-surface p-5 text-start shadow-rest",
                          "transition-[border-color,box-shadow,background-color] duration-150 ease",
                          "hover:border-ink/35 hover:shadow-rest",
                          "outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ink",
                          "disabled:cursor-wait",
                          opening && !isOpening && "opacity-70",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="grid size-10 shrink-0 place-items-center rounded-card bg-ground text-ink-soft transition-colors duration-150 group-hover:bg-ink/6 group-hover:text-ink">
                            {isOpening
                              ? <Spinner size="small" label="Opening workflow" />
                              : <RiFlowChart aria-hidden className="size-5" />}
                          </div>
                          <WorkflowStatusBadges summary={entry.summary} />
                        </div>

                        <div className="mt-4 flex flex-1 flex-col gap-1.5">
                          <h3 className="text-heading text-ink">
                            {entry.summary.name}
                          </h3>
                          <p className="line-clamp-2 text-body text-ink-soft">
                            {entry.summary.description || "No description added"}
                          </p>
                        </div>

                        <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-3.5">
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-caption text-ink-soft">
                            <ScopeIcon aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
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
              <Table label="Workflows" className="rounded-panel border border-line bg-surface">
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
                            <div className="grid size-9 shrink-0 place-items-center rounded-control bg-ground text-ink-soft">
                              <RiFlowChart aria-hidden className="size-5" />
                            </div>
                            <div className="min-w-0">
                              <span className="block text-compact font-semibold text-ink">{entry.summary.name}</span>
                              <span className="line-clamp-1 text-caption font-normal text-ink-soft">
                                {entry.summary.description || "No description added"}
                              </span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1.5 text-compact font-normal text-ink-soft">
                            <ScopeIcon aria-hidden className="size-4 shrink-0 text-ink-soft" />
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
                            ? <Spinner size="small" label="Opening workflow" />
                            : <RiArrowRightSLine aria-hidden className="size-5 text-ink-soft rtl:rotate-180" />}
                        </TableCell>
                      </TableRow>
                    );
                  }}
                </TableBody>
              </Table>
            )
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-panel border border-line bg-surface px-6 py-16 text-center">
              <div className="grid size-11 place-items-center rounded-card bg-ground text-ink-soft">
                <RiFlowChart aria-hidden className="size-5" />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-heading font-medium text-ink">
                  {hasFilters ? "No matching workflows" : failed.length ? "No workflows loaded" : "No workflows yet"}
                </p>
                <p className="text-compact font-normal text-ink-soft">
                  {hasFilters
                    ? "Try adjusting your search or filter."
                    : failed.length
                      ? "Check the error above and retry loading."
                      : "Create a workflow from scratch or start from a template."}
                </p>
              </div>
              {hasFilters ? (
                <Button size="small" variant="secondary" onPress={() => { setSearch(""); setFilter("all"); }}>
                  Clear filters
                </Button>
              ) : !failed.length && (
                <Button variant="primary" size="small" icon={RiAddLine} isDisabled={!workspaces.length} onPress={() => setCreating(true)}>
                  New workflow
                </Button>
              )}
            </div>
          )}
        </div>
      </section>
      <ScrollFade progress={fade.progress} on="ground" />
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
