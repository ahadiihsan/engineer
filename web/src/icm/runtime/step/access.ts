import type { NodeDef, NodeExecStatus } from "../../types";
import type { AgentActivity } from "../agentActivity";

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
export function stepAccess({ node, status, downstream, isOver, canPropose }: {
  node: NodeDef;
  status: NodeExecStatus;
  /** The later step the work has already reached, if any. */
  downstream: NodeDef | null;
  /** Whether the work went from here to the end of the workflow. */
  isOver: boolean;
  canPropose: boolean;
}) {
  const isShielded = SHIELDED.has(status);
  const isWorkable = status === "running" || status === "waiting_human";
  return { isShielded, canTickChecklist: isWorkable, editRoute: editRoute() };

  function editRoute(): EditRoute {
    if (node.participant.kind === "agent") return null;
    if (isWorkable) return "direct";
    if (status !== "completed") return null;
    if (!downstream) return isOver ? null : "reopen";
    return canPropose ? "propose" : null;
  }
}

/** What to do next in a step, or a document of it, that has nothing to show yet. */
export function emptyHint({ participant }: NodeDef, { isStartable, activity }: { isStartable: boolean; activity?: AgentActivity }): string {
  if (participant.kind === "human") {
    return isStartable ? "Start the step to write it." : "Write it here. An agent can answer your questions.";
  }
  if (participant.kind === "human_agent") {
    return isStartable ? "Start the step to work on it with an agent." : "Write it here, or let the agent write it in its session.";
  }
  if (participant.kind !== "agent") return isStartable ? "Start the step to go on." : "Nothing is needed from you here.";
  if (isStartable) return "The agent writes this document. Start the step to open its session.";
  if (activity === "waits") return "The agent writes this document. It goes on once you answer its question.";
  if (activity === "works") return "The agent writes this document, and is working on it.";
  return "The agent writes this document. Start it in its session.";
}

export function participantLabel({ participant }: NodeDef): string | null {
  if (participant.kind === "agent") return "Written by agent";
  if (participant.kind === "human") return "Written by human · Agent Q&A only";
  return participant.kind === "human_agent" ? "Collaborative (human & agent)" : null;
}
