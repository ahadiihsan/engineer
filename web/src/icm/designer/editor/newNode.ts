import type { NodeDef, NodeKind } from "../../types";
import { isUngroupedColumn } from "../boardColumns";
import { nodeLabels } from "../CustomNodes";

/** A node of this kind with nothing filled in yet. */
export function newNode(type: NodeKind["type"], x: number, y: number, boardGroup: string): NodeDef {
  return {
    id: `${type}-${crypto.randomUUID().slice(0, 8)}`,
    name: nodeLabels[type],
    description: "",
    instructions: "",
    instruction_constraints: [],
    kind: type === "join" ? { type, policy: { mode: "all_activated" } } : { type },
    context: { policy_refs: [], mount: [], reference: [], exclude: [], fresh_session: true, drift_policy: "warn_and_continue" },
    participant: type === "task" || type === "approval" ? { kind: "human" } : { kind: "system" },
    profile: "cognitive",
    requires_repo: false,
    targets: [],
    task_policy: { internal_tasks: [] },
    inputs: [],
    outputs: [],
    governance: {
      approval_required: type === "approval",
      approver_roles: [],
      allow_unlisted_ancestor_revision: false,
    },
    board_group: isUngroupedColumn(boardGroup) ? null : boardGroup,
    position_x: x,
    position_y: y,
  }
}
