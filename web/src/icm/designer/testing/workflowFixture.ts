import type { EdgeDef, NodeDef, NodeKind, PolicySummary, WorkflowDef } from "../../types";

export function makeNode(id: string, kind: NodeKind, patch: Partial<NodeDef> = {}): NodeDef {
  return {
    id,
    name: id,
    description: "",
    instructions: "",
    instruction_constraints: [],
    kind,
    context: { policy_refs: [], mount: [], reference: [], exclude: [], fresh_session: true, drift_policy: "warn_and_continue" },
    participant: kind.type === "task" || kind.type === "approval" ? { kind: "human" } : { kind: "system" },
    profile: "cognitive",
    requires_repo: false,
    targets: [],
    task_policy: { internal_tasks: [] },
    inputs: [],
    outputs: [],
    governance: { approval_required: kind.type === "approval", approver_roles: [], allow_unlisted_ancestor_revision: false },
    board_group: null,
    position_x: 0,
    position_y: 0,
    ...patch,
  };
}

export function makeEdge(from: string, to: string, patch: Partial<EdgeDef> = {}): EdgeDef {
  return { id: `${from}-${to}`, from, to, kind: "forward", priority: 0, is_default: false, ...patch };
}

export function makePolicy(id: string, patch: Partial<PolicySummary> = {}): PolicySummary {
  return { id, scope: "global", name: id, description: "", has_draft: false, latest_version: 1, versions: [1], ...patch };
}

/** Start, a planning step, a gate, a decision, two parallel steps, a join and an end, in two columns. */
export function makeWorkflow(patch: Partial<WorkflowDef> = {}): WorkflowDef {
  return {
    id: "delivery",
    scope: "workspace",
    name: "Delivery",
    description: "Ships work",
    version: 3,
    nodes: [
      makeNode("start", { type: "start" }, { name: "Start", position_y: 100 }),
      makeNode("plan", { type: "task" }, {
        name: "Plan",
        board_group: "Discovery",
        instructions: "Write the plan.",
        outputs: [
          { path: "plan.md", description: "The plan", required: true, non_empty: true },
          { path: "notes.md", description: "", required: false, non_empty: false },
        ],
        position_y: 260,
      }),
      makeNode("review", { type: "approval" }, {
        name: "Review",
        board_group: "Discovery",
        governance: { approval_required: true, approver_roles: ["pm"], allow_unlisted_ancestor_revision: false },
        position_y: 420,
      }),
      makeNode("route", { type: "decision" }, { name: "Route", board_group: "Build", position_x: 700, position_y: 100 }),
      makeNode("fork", { type: "split" }, { name: "Fork", board_group: "Build", position_x: 700, position_y: 260 }),
      makeNode("api", { type: "task" }, {
        name: "Build API",
        board_group: "Build",
        profile: "execution",
        participant: { kind: "agent", runner: "" },
        position_x: 600,
        position_y: 420,
      }),
      makeNode("checks", { type: "task" }, {
        name: "Run checks",
        board_group: "Build",
        profile: "automation",
        automation: { kind: "allowed_command", command_id: "lint", args: ["--strict"] },
        position_x: 900,
        position_y: 420,
      }),
      makeNode("merge", { type: "join", policy: { mode: "all_activated" } }, { name: "Merge", board_group: "Build", position_x: 700, position_y: 580 }),
      makeNode("end", { type: "end" }, { name: "End", board_group: "Build", position_x: 700, position_y: 740 }),
    ],
    edges: [
      makeEdge("start", "plan"),
      makeEdge("plan", "review"),
      makeEdge("review", "plan", { id: "rework", kind: "revision", label: "Rework" }),
      makeEdge("review", "route"),
      makeEdge("route", "end", { is_default: true, label: "Stop" }),
      makeEdge("route", "fork", {
        priority: 2,
        condition: { type: "compare", field: "governance.decision", op: "eq", value: "approved" },
      }),
      makeEdge("fork", "api"),
      makeEdge("fork", "checks"),
      makeEdge("api", "merge"),
      makeEdge("checks", "merge"),
      makeEdge("merge", "end"),
    ],
    ...patch,
  };
}
