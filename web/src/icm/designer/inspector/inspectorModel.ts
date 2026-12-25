import type { EdgeDef, NodeDef, NodeKind } from "../../types";

export const routingHelp = {
  start: "No work runs inside Start. When a run begins, it automatically moves from here to the connected next step.",
  end: "No work runs inside End. Reaching this node finishes this path of the workflow.",
  decision: "Exclusive router (if / else). Checks outgoing branches by priority and follows only the first match — or Default if none match. Fails if no branch matches.",
  split: "Parallel fan-out (fork). Activates every matching outgoing branch at the same time. Pair it with a Join later to wait for them.",
  join: "Synchronization barrier (merge). Holds execution until incoming parallel branches satisfy the Merge rule below.",
  approval: "Human gate. Pauses the run here until an approver approves, requests revision, or rejects.",
} as const;

export const detailsDescriptions: Record<NodeKind["type"], string> = {
  start: "Optional label, notes, and where Start appears on the editor canvas.",
  end: "Optional label, notes, and board column for this exit point.",
  decision: "Name, notes, and board column. Configure routing rules on each outgoing branch below.",
  split: "Name, notes, and board column. Configure parallel branches below.",
  join: "Name, notes, and board column. Configure synchronization in Merge rule below.",
  approval: "Name, review instructions, guardrails, and board column for this approval gate.",
  task: "Name, instructions, guardrails, and board column for this work step.",
};

/** Kinds that only steer the run: no work happens inside them. */
export function isRoutingKind(kind: NodeKind["type"]): boolean {
  return kind !== "task" && kind !== "approval";
}

export interface NodeConnections {
  incomingEdges: EdgeDef[];
  outgoingEdges: EdgeDef[];
  /** Forward branches in the order a Decision checks them, with the fallback last. */
  orderedDecisionBranches: EdgeDef[];
  /** What the general list of connections shows for this kind of node. */
  connections: EdgeDef[];
}

export function getNodeConnections(node: NodeDef, edges: EdgeDef[]): NodeConnections {
  const incomingEdges = edges.filter((edge) => edge.to === node.id);
  const outgoingEdges = edges.filter((edge) => edge.from === node.id);
  const orderedDecisionBranches = [...outgoingEdges]
    .filter((edge) => edge.kind === "forward")
    .sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? 1 : -1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id.localeCompare(b.id);
    });
  const connections = node.kind.type === "start"
    ? outgoingEdges
    : node.kind.type === "end"
      ? incomingEdges
      : edges.filter((edge) => edge.from === node.id || edge.to === node.id);
  return { incomingEdges, outgoingEdges, orderedDecisionBranches, connections };
}

export function countContextItems({ context, targets }: NodeDef): number {
  return context.policy_refs.length + context.mount.length + context.reference.length + targets.length;
}

export function countArtifacts(node: NodeDef): number {
  return node.inputs.length + node.outputs.length;
}

export interface InspectorTab {
  /** The title of the section it shows. */
  id: string;
  label: string;
  count?: number | string;
}

export function getInspectorTabs(node: NodeDef, links: NodeConnections): InspectorTab[] {
  const { incomingEdges, outgoingEdges, orderedDecisionBranches, connections } = links;

  switch (node.kind.type) {
    case "decision":
      return [
        { id: "Details", label: "Details" },
        { id: "Branches", label: "Branches", count: orderedDecisionBranches.length || undefined },
        { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
      ];
    case "split":
      return [
        { id: "Details", label: "Details" },
        { id: "Parallel branches", label: "Parallel", count: outgoingEdges.length || undefined },
        { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
      ];
    case "join":
      return [
        { id: "Details", label: "Details" },
        { id: "Merge rule", label: "Merge rule" },
        { id: "Waiting for", label: "Waiting", count: incomingEdges.length || undefined },
        { id: "After merge", label: "After merge", count: outgoingEdges.length || undefined },
      ];
    case "start":
      return [
        { id: "Details", label: "Details" },
        { id: "Next steps", label: "Next steps", count: outgoingEdges.length || undefined },
      ];
    case "end":
      return [
        { id: "Details", label: "Details" },
        { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
      ];
    default: {
      const { governance } = node;
      const contextCount = countContextItems(node);
      const artifactCount = countArtifacts(node);
      const taskBadge = node.task_policy.internal_tasks.length > 0
        ? node.task_policy.internal_tasks.length
        : (node.task_policy.managed_tasks?.generates_tasks || node.task_policy.managed_tasks?.executes_tasks)
          ? "•"
          : undefined;
      return [
        { id: "Details", label: "Details" },
        { id: "Connections", label: "Links", count: connections.length || undefined },
        { id: "Context", label: "Context", count: contextCount || undefined },
        { id: "Participation", label: "Actor" },
        { id: "Execution", label: "Run" },
        { id: "Artifacts", label: "Files", count: artifactCount || undefined },
        { id: "Tasks", label: "Tasks", count: taskBadge },
        { id: "Governance", label: "Review", count: governance.approval_required ? "Gate" : undefined },
      ];
    }
  }
}
