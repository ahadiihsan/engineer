import type { NodeDef, NodeExecStatus } from "../../types";

const SHIELDED: ReadonlySet<NodeExecStatus> = new Set([
  "awaiting_approval", "completed", "failed", "cancelled", "superseded",
]);

/** What pressing Edit does: write now, reopen the step first, or ask the step that holds the work. */
export type EditRoute = "direct" | "reopen" | "propose" | null;

/**
 * Who may change a step's documents, and how.
 * - agent: only the agent writes; people step in through the session or the review
 * - human_agent: both write
 * - human: only the person writes; the agent answers questions
 */
export function stepAccess({ node, status, downstream, canPropose }: {
  node: NodeDef;
  status: NodeExecStatus;
  /** The later step the work has already reached, if any. */
  downstream: NodeDef | null;
  canPropose: boolean;
}) {
  const isShielded = SHIELDED.has(status);
  const isWorkable = status === "running" || status === "waiting_human";
  return { isShielded, canTickChecklist: isWorkable, editRoute: editRoute() };

  function editRoute(): EditRoute {
    if (node.participant.kind === "agent") return null;
    if (isWorkable) return "direct";
    if (status !== "completed") return null;
    if (!downstream) return "reopen";
    return canPropose ? "propose" : null;
  }
}

export function participantLabel({ participant }: NodeDef): string | null {
  if (participant.kind === "agent") return "Written by agent";
  if (participant.kind === "human") return "Written by human · Agent Q&A only";
  return participant.kind === "human_agent" ? "Collaborative (human & agent)" : null;
}
