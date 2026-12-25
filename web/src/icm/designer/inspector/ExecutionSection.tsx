import { TextField } from "@/ds/TextField";
import { Choice, Lines } from "../../fields";
import type { NodeDef } from "../../types";
import { Section } from "./Section";
import { SwitchWithTip } from "./SwitchWithTip";

export function ExecutionSection({ node, onChange }: { node: NodeDef; onChange: (patch: Partial<NodeDef>) => void }) {
  const { automation } = node;

  return (
    <Section
      title="Execution"
      description="Controls the execution mode and whether this step requires a repository or runs a deterministic automation."
    >
      <Choice<NodeDef["profile"]>
        label="Profile"
        tip="Controls repository write permissions and execution behavior for this step."
        value={node.profile}
        options={[
          ["cognitive", "Cognitive", "Read-only on repositories; writes step artifacts only (planning, specs, reviews)."],
          ["execution", "Execution", "Allows read/write access to repositories (subject to Target rules and policies)."],
          ["automation", "Automation", "Runs deterministic checks or allowlisted commands without open-ended coding."],
        ]}
        onChange={(profile) => onChange({ profile })}
      />
      <SwitchWithTip
        isSelected={node.requires_repo}
        onChange={(requires_repo) => onChange({ requires_repo })}
        label="Requires repository"
        tip="When enabled, this step expects a workspace repository target to be present before starting."
      />
      {node.profile === "automation" && (
        <>
          <Choice<"none" | "verify_target" | "allowed_command">
            label="Automation capability"
            tip="Select which deterministic capability runs for this Automation step."
            value={automation?.kind ?? "none"}
            options={[
              ["none", "None", "No built-in automation command attached."],
              ["verify_target", "Verify target", "Runs configured verification checks against a target repository."],
              ["allowed_command", "Allowed command", "Runs a pre-approved command ID with optional arguments."],
            ]}
            onChange={(nextKind) => onChange({
              automation: nextKind === "verify_target"
                ? { kind: nextKind, repo: "" }
                : nextKind === "allowed_command"
                  ? { kind: nextKind, command_id: "" }
                  : null,
            })}
          />
          {automation?.kind === "verify_target" && (
            <TextField
              label="Verify repository"
              size="small"
              value={automation.repo}
              onChange={(repo) => onChange({ automation: { ...automation, repo } })}
            />
          )}
          {automation?.kind === "allowed_command" && (
            <>
              <TextField
                label="Command ID"
                size="small"
                value={automation.command_id}
                onChange={(command_id) => onChange({ automation: { ...automation, command_id } })}
              />
              <Lines label="Arguments" value={automation.args ?? []} onChange={(args) => onChange({ automation: { ...automation, args } })} />
            </>
          )}
        </>
      )}
    </Section>
  );
}
