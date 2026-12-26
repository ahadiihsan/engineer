import { isUngroupedColumn } from "../../designer/boardColumns";
import type { BoardWorkItemEntry, ManagedTask, NodeDef, WorkflowDef } from "../../types";
import { taskOwner } from "../runActions";
import { getPrimaryActiveNode, inFlowOrder, latestExecMap } from "./model";

/** For a workflow that names no columns: a card moves on once its work begins, and once it ends. */
const USUAL_COLUMNS = ["Start", "Active", "Done"];
const USUAL_ACTIVE = 1;

const columnName = (node: NodeDef) => {
  const name = node.board_group?.trim();
  return name && !isUngroupedColumn(name) ? name : null;
};

export function boardColumnsOf(workflow: WorkflowDef | null | undefined): string[] {
  const named = workflow ? inFlowOrder(workflow).flatMap((node) => columnName(node) ?? []) : [];
  return named.length > 0 ? [...new Set(named)] : USUAL_COLUMNS;
}

export interface BoardEntry {
  workspaceId: string;
  entry: BoardWorkItemEntry;
}

/** What one work item shows in one column. */
export interface BoardRow extends BoardEntry {
  /** Its own card, or null while its tasks already say everything. */
  card: { activeNode: NodeDef | null } | null;
  tasks: ManagedTask[];
}

/** A step without a column stays where the work came from, or goes where it leads. */
function columnOfStep(step: NodeDef, workflow: WorkflowDef, columns: string[]): string {
  const nodes = inFlowOrder(workflow);
  const at = nodes.findIndex(({ id }) => id === step.id);
  const nearest = [step, ...nodes.slice(0, Math.max(at, 0)).reverse(), ...nodes.slice(at + 1)];
  const found = nearest.map(columnName).find((name) => name && columns.includes(name));
  return found ?? columns[Math.min(USUAL_ACTIVE, columns.length - 1)];
}

function placeItem(entry: BoardWorkItemEntry, columns: string[], workflow: WorkflowDef | null) {
  const activeNode = entry.run && workflow ? getPrimaryActiveNode(entry, workflow) : null;
  const isAtEnd = entry.run?.status === "completed" || activeNode?.kind.type === "end";
  if (isAtEnd) return { column: columns[columns.length - 1], activeNode };
  if (!activeNode || !workflow || activeNode.kind.type === "start") return { column: columns[0], activeNode };
  return { column: columnOfStep(activeNode, workflow, columns), activeNode };
}

/** Whether the tasks shown next to it say all there is to say: their step is the one at work, and it runs. */
function speaksThroughTasks({ run, waiting = [] }: BoardWorkItemEntry, activeNode: NodeDef | null, owners: ReadonlySet<string | undefined>) {
  if (!run || !activeNode || !owners.has(activeNode.id)) return false;
  return latestExecMap(run).get(activeNode.id)?.status === "running" && waiting.every(({ task_id }) => task_id);
}

function rowsOf({ workspaceId, entry }: BoardEntry, columns: string[], fallback: WorkflowDef | null): [string, BoardRow][] {
  const workflow = entry.workflow ?? fallback;
  const place = placeItem(entry, columns, workflow);
  const tasks = entry.tasks
    .map((task) => {
      const owner = workflow ? taskOwner(workflow, task) ?? workflow.nodes.find(({ id }) => id === task.meta.origin_node_id) : undefined;
      const isFinished = task.meta.status === "done" || task.meta.status === "cancelled";
      const column = workflow && owner && columnName(owner) ? columnOfStep(owner, workflow, columns) : place.column;
      return { task, owner, isFinished, column };
    })
    // Finished tasks go with their work item: once it moves on, its card counts them.
    .filter(({ isFinished, column }) => !isFinished || column === place.column);

  return columns.flatMap((column): [string, BoardRow][] => {
    const here = tasks.filter((each) => each.column === column);
    const owners = new Set(here.filter(({ isFinished }) => !isFinished).map(({ owner }) => owner?.id));
    const hasCard = column === place.column && !speaksThroughTasks(entry, place.activeNode, owners);
    if (!hasCard && here.length === 0) return [];
    return [[column, {
      workspaceId, entry, card: hasCard ? { activeNode: place.activeNode } : null, tasks: here.map(({ task }) => task),
    }]];
  });
}

/** Every column with what is in it. No work item is left out: it has its own card, or its tasks stand for it. */
export function placeOnBoard(entries: readonly BoardEntry[], columns: string[], workflow: WorkflowDef | null): Map<string, BoardRow[]> {
  const placed = entries.flatMap((entry) => rowsOf(entry, columns, workflow));
  return new Map(columns.map((name) => [name, placed.filter(([column]) => column === name).map(([, row]) => row)]));
}
