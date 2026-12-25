import { TextField } from "@/ds/TextField";
import { InfoTip, Lines, TipLabel } from "../../fields";
import type { NodeDef } from "../../types";
import { InstructionExampleButton } from "./InstructionExampleButton";

/** What a step should do and must not do. */
export function BehaviorFields({ node, onChange }: { node: NodeDef; onChange: (patch: Partial<NodeDef>) => void }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-compact text-ink">
            Instructions
            <InfoTip
              label="About Instructions"
              text="The main prompt or playbook for what to accomplish at this step. Only applies to this node."
            />
          </span>
          <InstructionExampleButton
            kind={node.kind.type}
            currentValue={node.instructions}
            onInsert={(instructions) => onChange({ instructions })}
          />
        </div>
        <TextField
          aria-label="Instructions"
          size="small"
          rows={6}
          placeholder="Describe what should happen at this step…"
          value={node.instructions}
          onChange={(instructions) => onChange({ instructions })}
        />
      </div>
      <Lines
        label={
          <TipLabel
            text="Instruction constraints"
            tip="Non-negotiable rules or do-nots (e.g. 'No unrequested refactors'). Unlike Instructions, these merge with constraints from any attached Context policies into the step's resolved snapshot."
          />
        }
        hint="One guardrail per line · Merged with attached context policies"
        value={node.instruction_constraints}
        onChange={(instruction_constraints) => onChange({ instruction_constraints })}
      />
    </>
  );
}
