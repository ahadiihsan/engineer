import { useCallback, useEffect, useMemo, useState } from "react";
import { RiFlowChart, RiRefreshLine, RiSettings3Line } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Skeleton } from "@/ds/Skeleton";
import { Tag } from "@/ds/Tag";
import { SearchField } from "@/ds/TextField";
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { ActorProfile, BoardWorkItemEntry, IcmWorkItem, ManagedTask, NodeDef, WorkflowAssignmentsResponse, WorkspaceBoardResponse } from "../types";
import { BoardColumn } from "./board/BoardColumn";
import { deriveColumnsFromWorkflow, resolveColumnMark, resolveTaskColumn, resolveWorkItemColumn, workflowKey } from "./board/model";
import { NewWorkItemMenu } from "./board/NewWorkItemMenu";
import { TaskGroup } from "./board/TaskGroup";
import { WorkItemCard } from "./board/WorkItemCard";
import { WorkItemDetail } from "./detail/WorkItemDetail";
import { CreateIcmWorkItemModal, IcmIntakeChatModal } from "./IcmNewWorkItem";
import { WorkflowAssignmentsModal } from "./WorkflowAssignmentsModal";
import { WorkspaceGroupPicker } from "./WorkspaceGroupPicker";

interface GroupedTaskEntry {
  workspaceId: string;
  entry: BoardWorkItemEntry;
  task: ManagedTask;
}

const SELECTED_RUN_WORKSPACES_KEY = "engineer.icm.selectedRunWorkspaces";

function readPersistedRunWorkspaces(fallbackWorkspaceId: string): string[] {
  try {
    const raw = window.localStorage.getItem(SELECTED_RUN_WORKSPACES_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const ids = [...new Set(parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0))];
        if (ids.length > 0) return ids;
      }
    }
  } catch {
    // Ignore storage read or parse errors.
  }
  return fallbackWorkspaceId ? [fallbackWorkspaceId] : [];
}

export function RunBoardView({ workspaceId, workspaces, onOpenDesigner }: {
  workspaceId: string;
  workspaces: WorkspaceSummary[];
  onOpenDesigner?: () => void;
}) {
  const [assignments, setAssignments] = useState<WorkflowAssignmentsResponse | null>(null);
  const [selectedWsIds, setSelectedWsIds] = useState<string[]>(() => readPersistedRunWorkspaces(workspaceId));

  useEffect(() => {
    try {
      if (!selectedWsIds.length) {
        if (assignments && assignments.workspaces.length === 0) {
          window.localStorage.removeItem(SELECTED_RUN_WORKSPACES_KEY);
        }
        return;
      }
      window.localStorage.setItem(SELECTED_RUN_WORKSPACES_KEY, JSON.stringify(selectedWsIds));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }, [selectedWsIds, assignments]);
  const [boards, setBoards] = useState<Record<string, WorkspaceBoardResponse>>({});
  const [actorsByWs, setActorsByWs] = useState<Record<string, ActorProfile[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [change, setChange] = useState(0);
  const [assignmentsOpen, setAssignmentsOpen] = useState(false);
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [intakeFor, setIntakeFor] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<{
    workspaceId: string;
    itemId: string;
    runId: string | null;
    workItem?: IcmWorkItem;
    initialView: "stage" | "graph" | "tasks";
    initialTaskId: string | null;
  } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const nextAssignments = await icmApi.getWorkflowAssignments();
      setAssignments(nextAssignments);
      setSelectedWsIds((prev) => {
        const valid = prev.filter((id) => nextAssignments.workspaces.some((w) => w.workspace_id === id));
        if (valid.length > 0) {
          const anchor = nextAssignments.workspaces.find((w) => w.workspace_id === valid[0]);
          const anchorKey = workflowKey(anchor?.effective_workflow);
          return valid.filter((id) => {
            const ws = nextAssignments.workspaces.find((w) => w.workspace_id === id);
            return workflowKey(ws?.effective_workflow) === anchorKey;
          });
        }
        const preferred = nextAssignments.workspaces.find((w) => w.workspace_id === workspaceId)
          ?? nextAssignments.workspaces[0];
        return preferred ? [preferred.workspace_id] : [];
      });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, change]);

  // Fetch boards + actors for selected workspaces
  const hasRegisteredWorkspace = workspaces.length > 0 || Boolean(assignments?.workspaces.length);
  useEffect(() => {
    if (!selectedWsIds.length || !hasRegisteredWorkspace) return;
    let active = true;
    Promise.all(
      selectedWsIds.map(async (wsId) => {
        const [board, dir] = await Promise.all([
          icmApi.getWorkspaceBoard(wsId),
          icmApi.getActors(wsId).catch(() => ({ actors: [] as ActorProfile[] })),
        ]);
        return [wsId, board, dir.actors] as const;
      }),
    ).then(
      (results) => {
        if (!active) return;
        setBoards((prev) => {
          const next = { ...prev };
          for (const [wsId, board] of results) next[wsId] = board;
          return next;
        });
        setActorsByWs((prev) => {
          const next = { ...prev };
          for (const [wsId, , actors] of results) next[wsId] = actors;
          return next;
        });
      },
      (err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => { active = false; };
  }, [selectedWsIds, change, hasRegisteredWorkspace]);

  // Subscribe to SSE refreshes for selected workspaces
  useEffect(() => {
    if (!selectedWsIds.length) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setChange((v) => v + 1), 220);
    };
    const sources = selectedWsIds.map((wsId) => {
      const qs = new URLSearchParams({ workspace: wsId, icm: "true" });
      const ev = new EventSource(`/api/events?${qs}`);
      ev.onmessage = schedule;
      return ev;
    });
    return () => {
      window.clearTimeout(timer);
      sources.forEach((ev) => ev.close());
    };
  }, [selectedWsIds]);

  const activeAnchorWs = useMemo(() => {
    if (!assignments) return undefined;
    return assignments.workspaces.find((w) => selectedWsIds.includes(w.workspace_id));
  }, [assignments, selectedWsIds]);

  const activeWfInfo = activeAnchorWs?.effective_workflow ?? null;
  const activeWfKey = activeAnchorWs ? workflowKey(activeAnchorWs.effective_workflow) : null;
  const activeWfDef = useMemo(() => {
    for (const wsId of selectedWsIds) {
      const def = boards[wsId]?.workflow_def;
      if (def) return def;
    }
    return null;
  }, [selectedWsIds, boards]);

  const boardColumns = useMemo(() => {
    const derived = deriveColumnsFromWorkflow(activeWfDef);
    if (derived.length > 0) return derived;
    return ["Start", "Active", "Done"];
  }, [activeWfDef]);

  const allEntries = useMemo(() => {
    const list: Array<{ workspaceId: string; entry: BoardWorkItemEntry }> = [];
    const q = search.trim().toLowerCase();
    for (const wsId of selectedWsIds) {
      const board = boards[wsId];
      if (!board) continue;
      for (const entry of board.items) {
        if (q) {
          const hay = [
            wsId,
            entry.work_item.id,
            entry.work_item.title,
            entry.work_item.work_type,
            ...entry.tasks.map((t) => `${t.meta.id} ${t.meta.title} ${t.meta.target_repo ?? ""}`),
          ].join(" ").toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({ workspaceId: wsId, entry });
      }
    }
    return list;
  }, [selectedWsIds, boards, search]);

  const itemsByCol = useMemo(() => {
    const map = new Map<string, Array<{ workspaceId: string; entry: BoardWorkItemEntry; activeNode: NodeDef | null }>>();
    const tasksMap = new Map<string, GroupedTaskEntry[]>();
    for (const col of boardColumns) {
      map.set(col, []);
      tasksMap.set(col, []);
    }
    for (const { workspaceId: wsId, entry } of allEntries) {
      const resolved = resolveWorkItemColumn(entry, boardColumns, activeWfDef);
      if (entry.tasks.length > 0) {
        const activeCol = resolved.column;
        const activeTaskCols = new Set<string>();
        // Show managed task cards in their executor/origin column while the work item is still
        // in that column or the task is not yet done/cancelled. Once a work item advances past
        // Execution with all tasks done, hide the stale duplicate cards and show a task badge
        // on the parent work item card in its current column (matching legacy Board).
        for (const task of entry.tasks) {
          const col = resolveTaskColumn(task, entry, boardColumns, activeWfDef);
          const isFinished = task.meta.status === "done" || task.meta.status === "cancelled";
          if (!isFinished || col === activeCol) {
            tasksMap.get(col)?.push({ workspaceId: wsId, entry, task });
            activeTaskCols.add(col);
          }
        }
        // Keep the parent work item card visible if its active node is NOT solely executing those tasks
        const hasTaskInSameCol = activeTaskCols.has(activeCol);
        if (!hasTaskInSameCol || entry.run?.status === "completed") {
          map.get(activeCol)?.push({ workspaceId: wsId, entry, activeNode: resolved.activeNode });
        }
      } else {
        map.get(resolved.column)?.push({ workspaceId: wsId, entry, activeNode: resolved.activeNode });
      }
    }
    return { map, tasksMap };
  }, [allEntries, boardColumns, activeWfDef]);

  function toggleWorkspace(wsId: string) {
    setSelectedWsIds((prev) => {
      if (prev.includes(wsId)) {
        return prev.length > 1 ? prev.filter((id) => id !== wsId) : prev;
      }
      return [...prev, wsId];
    });
  }

  function switchGroup(wsId: string) {
    setSelectedWsIds([wsId]);
    setActiveRun(null);
  }

  const allWorkspacesEmpty = workspaces.length === 0 && !assignments?.workspaces.length;
  if (allWorkspacesEmpty) {
    return <p className="grid flex-1 place-items-center p-6 text-body text-ink-soft">Add a workspace to use ICM Runs.</p>;
  }

  const isMultiWs = selectedWsIds.length > 1;
  const primaryWsId = selectedWsIds[0] ?? workspaceId;

  const openItem = (wsId: string, entry: BoardWorkItemEntry, taskId: string | null = null) =>
    setActiveRun({
      workspaceId: wsId,
      itemId: entry.work_item.id,
      runId: entry.run?.id ?? null,
      workItem: entry.work_item,
      initialView: taskId ? "tasks" : "stage",
      initialTaskId: taskId,
    });

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface text-ink">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-3 py-3 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {assignments && (
            <WorkspaceGroupPicker
              workspaces={assignments.workspaces}
              selectedIds={selectedWsIds}
              activeWfKey={activeWfKey}
              onToggle={toggleWorkspace}
              onSwitchGroup={switchGroup}
            />
          )}
          <Button
            variant="quiet"
            icon={RiFlowChart}
            trailingIcon={RiSettings3Line}
            tip="Choose the workflow each workspace follows"
            onPress={() => setAssignmentsOpen(true)}
          >
            <span className="max-w-56 truncate">{activeWfInfo ? activeWfInfo.name : "No workflow assigned"}</span>
            {activeAnchorWs?.uses_global && <Tag tone="outline">Global</Tag>}
          </Button>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SearchField
            label="Filter work items and tasks"
            placeholder="Search items or tasks…"
            value={search}
            onChange={setSearch}
            className="w-60"
          />
          <IconButton variant="secondary" icon={RiRefreshLine} label="Refresh the board" onPress={() => setChange((v) => v + 1)} />
          <NewWorkItemMenu
            workspaceIds={selectedWsIds.length > 0 ? selectedWsIds : [primaryWsId]}
            isDisabled={!primaryWsId}
            onWriteOne={() => setCreateFor(primaryWsId)}
            onAskAgent={setIntakeFor}
          />
        </div>
      </header>

      {error && (
        <div className="border-b border-line px-4 py-2">
          <ErrorNotice message={error} />
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 gap-3 p-3 sm:p-4">
          {[0, 1, 2].map((lane) => (
            <div key={lane} className="w-76 shrink-0 rounded-panel bg-ground lg:flex-1">
              <Skeleton label={lane === 0 ? "Loading the board" : ""} rows={4} className="p-4" />
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto p-3 sm:p-4">
          {boardColumns.map((col, colIdx) => {
            const colItems = itemsByCol.map.get(col) ?? [];
            const colTasks = itemsByCol.tasksMap.get(col) ?? [];

            // The tasks of one work item stay together under it.
            const taskGroups = new Map<string, { workspaceId: string; entry: BoardWorkItemEntry; tasks: ManagedTask[] }>();
            for (const row of colTasks) {
              const key = `${row.workspaceId}:${row.entry.work_item.id}`;
              const group = taskGroups.get(key) ?? { workspaceId: row.workspaceId, entry: row.entry, tasks: [] };
              taskGroups.set(key, { ...group, tasks: [...group.tasks, row.task] });
            }

            return (
              <BoardColumn
                key={col}
                index={colIdx}
                name={col}
                mark={resolveColumnMark(col, colIdx, boardColumns.length)}
                count={colItems.length + colTasks.length}
              >
                {colItems.map(({ workspaceId: wsId, entry, activeNode }) => (
                  <WorkItemCard
                    key={`${wsId}:${entry.work_item.id}`}
                    entry={entry}
                    workspaceId={isMultiWs ? wsId : undefined}
                    activeNode={activeNode}
                    onOpen={() => openItem(wsId, entry)}
                  />
                ))}
                {[...taskGroups.values()].map((group) => (
                  <TaskGroup
                    key={`tasks:${group.workspaceId}:${group.entry.work_item.id}`}
                    entry={group.entry}
                    workspaceId={group.workspaceId}
                    tasks={group.tasks}
                    showsWorkspace={isMultiWs}
                    onOpenItem={() => openItem(group.workspaceId, group.entry)}
                    onOpenTask={(taskId) => openItem(group.workspaceId, group.entry, taskId)}
                  />
                ))}
              </BoardColumn>
            );
          })}
        </div>
      )}

      {activeRun && (() => {
        const navIdx = allEntries.findIndex(
          (row) => row.workspaceId === activeRun.workspaceId && row.entry.work_item.id === activeRun.itemId,
        );
        const prevRow = navIdx > 0 ? allEntries[navIdx - 1] : undefined;
        const nextRow = navIdx >= 0 && navIdx < allEntries.length - 1 ? allEntries[navIdx + 1] : undefined;
        const goToRow = (row: { workspaceId: string; entry: BoardWorkItemEntry }) => openItem(row.workspaceId, row.entry);
        return (
          <WorkItemDetail
            key={`${activeRun.workspaceId}:${activeRun.itemId}:${activeRun.runId ?? "new"}`}
            workspaceId={activeRun.workspaceId}
            itemId={activeRun.itemId}
            runId={activeRun.runId}
            workItem={activeRun.workItem}
            appliedWorkflow={boards[activeRun.workspaceId]?.effective_workflow ?? activeWfInfo}
            appliedWorkflowDef={boards[activeRun.workspaceId]?.workflow_def ?? activeWfDef}
            existingTags={[...new Set(allEntries.flatMap(({ entry }) => entry.work_item.tags ?? []))]}
            change={change}
            actors={actorsByWs[activeRun.workspaceId] ?? []}
            initialView={activeRun.initialView}
            initialTaskId={activeRun.initialTaskId}
            onRunStarted={(newRunId) => {
              setActiveRun((prev) => prev ? { ...prev, runId: newRunId, initialView: "stage" } : prev);
              setChange((v) => v + 1);
            }}
            onWorkItemUpdated={() => setChange((v) => v + 1)}
            onPrev={prevRow ? () => goToRow(prevRow) : undefined}
            onNext={nextRow ? () => goToRow(nextRow) : undefined}
            prevLabel={prevRow ? `${prevRow.entry.work_item.id} — ${prevRow.entry.work_item.title}` : undefined}
            nextLabel={nextRow ? `${nextRow.entry.work_item.id} — ${nextRow.entry.work_item.title}` : undefined}
            positionLabel={navIdx >= 0 ? `${navIdx + 1} of ${allEntries.length}` : undefined}
            onClose={() => setActiveRun(null)}
          />
        );
      })()}

      {assignmentsOpen && assignments && (
        <WorkflowAssignmentsModal
          assignments={assignments}
          onUpdated={(next) => {
            setAssignments(next);
            setChange((v) => v + 1);
          }}
          onOpenDesigner={onOpenDesigner}
          onClose={() => setAssignmentsOpen(false)}
        />
      )}

      {createFor && (
        <CreateIcmWorkItemModal
          isOpen
          workspaces={selectedWsIds.length > 0 ? selectedWsIds : [createFor]}
          defaultWorkspaceId={createFor}
          appliedWorkflow={activeWfInfo}
          existingTags={[...new Set(allEntries.flatMap(({ entry }) => entry.work_item.tags ?? []))]}
          onCreated={() => setChange((v) => v + 1)}
          onClose={() => {
            setCreateFor(null);
            setChange((v) => v + 1);
          }}
        />
      )}

      {intakeFor && (
        <IcmIntakeChatModal
          isOpen
          workspaceId={intakeFor}
          appliedWorkflow={activeWfInfo}
          onCreated={() => setChange((v) => v + 1)}
          onClose={() => {
            setIntakeFor(null);
            setChange((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
