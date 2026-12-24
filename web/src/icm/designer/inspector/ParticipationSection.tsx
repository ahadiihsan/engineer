import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { Choice, TipLabel } from "../../fields";
import type { ActorProfile, NodeDef, ParticipantSpec, WorkspaceCatalogDto } from "../../types";
import { AgentAndModelField } from "./AgentAndModelField";
import { Section } from "./Section";

const participantOptions: Array<readonly [ParticipantSpec["kind"], string, string]> = [
  ["human", "Human", "Waits for a person to perform or review this step."],
  ["agent", "Agent", "Runs autonomously using the selected coding agent runner."],
  ["human_agent", "Human + Agent", "Pairs an agent runner with human collaboration and oversight."],
  ["system", "System", "Automatic routing nodes only (Start, End, Decision, Split, Join)."],
];

function participantFor(kind: ParticipantSpec["kind"]): ParticipantSpec {
  switch (kind) {
    case "agent":
    case "human_agent": return { kind, runner: "" };
    default: return { kind };
  }
}

export function ParticipationSection({ node, actors, catalog, onChange }: {
  node: NodeDef;
  actors: ActorProfile[];
  catalog?: WorkspaceCatalogDto | null;
  onChange: (patch: Partial<NodeDef>) => void;
}) {
  const { participant } = node;
  const canAssign = participant.kind === "human" || participant.kind === "human_agent";
  const assignees: Array<[string, string]> = [
    ["unassigned", "Unassigned"],
    ...actors.map(({ id, name }): [string, string] => [`actor:${id}`, name ? `${name} (${id})` : id]),
  ];
  if (node.assignee && !actors.some(({ id }) => id === node.assignee)) {
    assignees.push([`actor:${node.assignee}`, node.assignee]);
  }

  return (
    <Section
      title="Participation"
      description="Defines who performs this step — a human, an AI agent, both working together, or the system."
    >
      <Choice
        label="Participant"
        tip="Who owns and runs this step. Structural routing nodes should stay on System."
        value={participant.kind}
        options={participantOptions}
        onChange={(nextKind) => onChange({
          participant: participantFor(nextKind),
          assignee: canAssign && (nextKind === "human" || nextKind === "human_agent") ? node.assignee : null,
        })}
      />
      {participant.kind === "human" && (
        <TextField
          label={<TipLabel text="Role" tip="Optional role label for who should handle this step (e.g., reviewer, product owner)." />}
          size="small"
          value={participant.role ?? ""}
          onChange={(role) => onChange({ participant: { ...participant, role: role || null } })}
        />
      )}
      {participant.kind === "human_agent" && (
        <TextField
          label={<TipLabel text="Human role" tip="Optional role label for the human collaborating with or supervising the agent." />}
          size="small"
          value={participant.human_role ?? ""}
          onChange={(human_role) => onChange({ participant: { ...participant, human_role: human_role || null } })}
        />
      )}
      {canAssign && (
        <>
          <Tag tone="strong" className="self-start rounded-full px-2 py-0.5">
            Advisory · Local
          </Tag>
          <Choice
            label="Suggested assignee"
            tip="Advisory local hint for who usually owns this step; does not enforce hard permissions."
            value={node.assignee ? `actor:${node.assignee}` : "unassigned"}
            options={assignees}
            onChange={(id) => onChange({ assignee: id === "unassigned" ? null : id.slice("actor:".length) })}
          />
        </>
      )}
      {(participant.kind === "agent" || participant.kind === "human_agent") && (
        <AgentAndModelField
          participant={participant}
          catalog={catalog}
          onChange={(nextParticipant) => onChange({ participant: nextParticipant })}
        />
      )}
    </Section>
  );
}
