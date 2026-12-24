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

function forwardEdges(workflow: WorkflowDef) {
  return workflow.edges.filter((edge) => edge.kind === "forward");
}

/** The step after `nodeId` that the work has already reached, preferring one still in progress. */
export function findDownstreamActiveNode(
  run: RunDetailDto,
  nodeId: string,
  executions: ReadonlyMap<string, NodeExecution>,
): NodeDef | null {
  const edges = forwardEdges(run.workflow);
  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const edge of edges) {
    if (edge.from !== nodeId) continue;
    queue.push(edge.to);
    depth.set(edge.to, 1);
  }
  const visited = new Set<string>();
  const reached: Array<{ node: NodeDef; depth: number; rank: number }> = [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const nodeDepth = depth.get(id) ?? 1;
    const node = run.workflow.nodes.find((candidate) => candidate.id === id);
    const status = executions.get(id)?.status;
    const rank = status && PROGRESS_RANK[status];
    if (node && rank && !ROUTING_KINDS.has(node.kind.type)) reached.push({ node, depth: nodeDepth, rank });
    for (const edge of edges) {
      if (edge.from !== id || visited.has(edge.to)) continue;
      queue.push(edge.to);
      depth.set(edge.to, nodeDepth + 1);
    }
  }
  const [first] = [...reached].sort((a, b) => b.rank - a.rank || b.depth - a.depth);
  return first?.node ?? null;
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
