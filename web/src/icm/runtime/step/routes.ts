import type { ConditionExpr, NodeDef, NodeExecution, RunDetailDto, WorkflowDef } from "../../types";

const ROUTING_KINDS: ReadonlySet<string> = new Set(["decision", "split", "join", "start", "end"]);

/** Whether a kind of node is worked on by someone. The others only route, and settle by themselves. */
export function isWorkedOn(kind: NodeDef["kind"]["type"]): boolean {
  return kind === "task" || kind === "approval";
}

/** How telling a later step's state is about where the work went. Other states say nothing. */
const PROGRESS_RANK: Partial<Record<NodeExecution["status"], number>> = {
  running: 3,
  waiting_human: 3,
  awaiting_approval: 3,
  blocked: 3,
  failed: 2,
  completed: 1,
};

/** Where someone goes on after a step: at one that can be started or is under way, not at a finished one. */
const NEXT_RANK: typeof PROGRESS_RANK = { ...PROGRESS_RANK, ready: 3, completed: undefined };

function forwardEdges(workflow: WorkflowDef) {
  return workflow.edges.filter((edge) => edge.kind === "forward");
}

/** Every node that comes after `nodeId`, nearest first, with how many edges away it is. */
function nodesAfter(workflow: WorkflowDef, nodeId: string): Array<{ node: NodeDef; depth: number }> {
  const edges = forwardEdges(workflow);
  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const edge of edges) {
    if (edge.from !== nodeId) continue;
    queue.push(edge.to);
    depth.set(edge.to, 1);
  }
  const visited = new Set<string>();
  const found: Array<{ node: NodeDef; depth: number }> = [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const nodeDepth = depth.get(id) ?? 1;
    const node = workflow.nodes.find((candidate) => candidate.id === id);
    if (node) found.push({ node, depth: nodeDepth });
    for (const edge of edges) {
      if (edge.from !== id || visited.has(edge.to)) continue;
      queue.push(edge.to);
      depth.set(edge.to, nodeDepth + 1);
    }
  }
  return found;
}

/** The step after `nodeId` that the work has already reached, preferring one still in progress. */
export function findDownstreamActiveNode(
  run: RunDetailDto,
  nodeId: string,
  executions: ReadonlyMap<string, NodeExecution>,
  ranks = PROGRESS_RANK,
): NodeDef | null {
  const reached = nodesAfter(run.workflow, nodeId).flatMap(({ node, depth }) => {
    const status = executions.get(node.id)?.status;
    const rank = status && ranks[status];
    return rank && !ROUTING_KINDS.has(node.kind.type) ? [{ node, depth, rank }] : [];
  });
  const [first] = reached.sort((a, b) => b.rank - a.rank || b.depth - a.depth);
  return first?.node ?? null;
}

/** Whether the work went from `nodeId` to the end of the workflow. After that the step cannot be reopened. */
export function hasReachedEnd(run: RunDetailDto, nodeId: string, executions: ReadonlyMap<string, NodeExecution>): boolean {
  return nodesAfter(run.workflow, nodeId)
    .some(({ node }) => node.kind.type === "end" && executions.get(node.id)?.status === "completed");
}

/** The step to go on with once `nodeId` is done. */
export function findNextStep(run: RunDetailDto, nodeId: string, executions: ReadonlyMap<string, NodeExecution>): NodeDef | null {
  return findDownstreamActiveNode(run, nodeId, executions, NEXT_RANK);
}

/** The steps `node` may be sent back to: earlier ones that someone works on. */
export function revisionTargets({ workflow }: RunDetailDto, node: NodeDef): NodeDef[] {
  const targets = new Set(
    workflow.edges.filter((edge) => edge.kind === "revision" && edge.from === node.id).map((edge) => edge.to),
  );
  if (node.governance.allow_unlisted_ancestor_revision) {
    const edges = forwardEdges(workflow);
    const visited = new Set([node.id]);
    const queue = [node.id];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const edge of edges) {
        if (edge.to !== id || visited.has(edge.from)) continue;
        targets.add(edge.from);
        visited.add(edge.from);
        queue.push(edge.from);
      }
    }
  }
  return workflow.nodes.filter(({ id, kind }) => targets.has(id) && id !== node.id && isWorkedOn(kind.type));
}

function comparedOutcomes(condition: ConditionExpr | null | undefined): string[] {
  if (condition?.type === "compare") {
    return condition.field === "result.outcome" && typeof condition.value === "string" ? [condition.value] : [];
  }
  if (condition?.type !== "all" && condition?.type !== "any") return [];
  return condition.conditions.flatMap((part) => (part.type === "compare" ? comparedOutcomes(part) : []));
}

/** The outcomes that the decisions right after `node` choose a path by. */
export function decisionOutcomes({ workflow }: RunDetailDto, node: NodeDef): string[] {
  const edges = forwardEdges(workflow);
  const outcomes = new Set<string>();
  const visited = new Set<string>();
  const queue = edges.filter((edge) => edge.from === node.id).map((edge) => edge.to);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const next = workflow.nodes.find((candidate) => candidate.id === id);
    if (next?.kind.type !== "decision") continue;
    for (const edge of edges) {
      if (edge.from !== next.id) continue;
      const { condition } = edge;
      const readsCondition = condition?.type === "all" || condition?.type === "any"
        || comparedOutcomes(condition).length > 0;
      if (readsCondition) comparedOutcomes(condition).forEach((outcome) => outcomes.add(outcome));
      else if (edge.is_default && edge.label?.trim()) outcomes.add(edge.label.trim());
    }
  }
  return [...outcomes];
}
