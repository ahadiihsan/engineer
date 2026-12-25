import { Tag } from "@/ds/Tag";
import type { ActorProfile, EdgeDef, NodeDef } from "../../types";
import { ApproverRolesField } from "./ApproverRolesField";
import { EdgeRow } from "./EdgeRow";
import { Section } from "./Section";
import { SwitchWithTip } from "./SwitchWithTip";

/** The earlier steps that a Revision connection leads back to. */
function RewindTargets({ node, nodes, edges, onEditEdge }: {
  node: NodeDef;
  nodes: NodeDef[];
  edges: EdgeDef[];
  onEditEdge: (edge: EdgeDef) => void;
}) {
  const revisionEdges = edges.filter((edge) => edge.from === node.id && edge.kind === "revision");
  if (revisionEdges.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-line px-3 py-2.5 text-caption font-normal text-ink-soft">
        No explicit Revision connections drawn from this step yet.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-caption text-ink-soft">
        Explicit rewind targets ({revisionEdges.length})
      </span>
      {revisionEdges.map((edge) => (
        <EdgeRow
          key={edge.id}
          edge={edge}
          outgoing
          nodes={nodes}
          showCondition
          onClick={() => onEditEdge(edge)}
        />
      ))}
    </div>
  );
}

export function GovernanceSection({ node, nodes, edges, actors, onChange, onEditEdge }: {
  node: NodeDef;
  nodes: NodeDef[];
  edges: EdgeDef[];
  actors: ActorProfile[];
  onChange: (patch: Partial<NodeDef>) => void;
  onEditEdge: (edge: EdgeDef) => void;
}) {
  const { governance } = node;
  const setGovernance = (patch: Partial<NodeDef["governance"]>) => onChange({ governance: { ...governance, ...patch } });

  return (
    <Section
      title="Governance"
      description="Control whether this step pauses for human sign-off and where reviewers can send work back for revisions."
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <SwitchWithTip
              isSelected={governance.approval_required}
              onChange={(approval_required) => setGovernance({ approval_required })}
              label="Requires approval"
              tip="Turns this step into an approval gate. The run pauses here until a reviewer approves, requests revisions, or rejects."
            />
            <p className="mt-1 ps-11 text-caption font-normal text-ink-soft">
              {governance.approval_required
                ? "Paused until approved. Downstream steps requiring approved inputs wait at this gate."
                : "Continues automatically when this step finishes. Turn on to pause for human sign-off."}
            </p>
          </div>
          {governance.approval_required && (
            <Tag tone="strong" className="shrink-0 rounded-full px-2 py-0.5">
              Gate active
            </Tag>
          )}
        </div>
      </div>

      {(governance.approval_required || governance.approver_roles.length > 0) && (
        <div className="border-t border-line pt-4">
          <ApproverRolesField
            value={governance.approver_roles}
            actors={actors}
            nodes={nodes}
            onChange={(approver_roles) => setGovernance({ approver_roles })}
          />
        </div>
      )}

      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <div className="flex flex-col gap-0.5">
          <span className="text-compact font-semibold text-ink">Revision & rewind rules</span>
          <p className="text-caption font-normal text-ink-soft">
            Choose which earlier steps a reviewer can send work back to when requesting changes.
          </p>
        </div>

        <RewindTargets node={node} nodes={nodes} edges={edges} onEditEdge={onEditEdge} />

        <div>
          <SwitchWithTip
            isSelected={governance.allow_unlisted_ancestor_revision}
            onChange={(allow_unlisted_ancestor_revision) => setGovernance({ allow_unlisted_ancestor_revision })}
            label="Allow sending back to any earlier step"
            tip="Technical flag: allow_unlisted_ancestor_revision. When on, reviewers can request revisions to any earlier forward ancestor even if no dashed Revision edge is drawn."
          />
          <p className="mt-1 ps-11 text-caption font-normal text-ink-soft">
            {governance.allow_unlisted_ancestor_revision
              ? "Reviewers can rewind to any earlier step in the flow, with or without a Revision line."
              : "Reviewers can only rewind along Revision connections drawn on the canvas."}
          </p>
        </div>
      </div>
    </Section>
  );
}
