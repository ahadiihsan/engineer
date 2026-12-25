import { useState } from "react";
import { RiLightbulbLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Popover } from "@/ds/Popover";
import type { NodeDef } from "../../types";

const instructionExamples = {
  task: `Review the incoming brief and draft an implementation plan.\n\n1. Inspect the affected modules and current conventions.\n2. Break the change into small, testable steps.\n3. List risks, open questions, and verification commands.\n4. Write the plan to the declared output artifact.`,
  approval: `Check that the spec covers scope, acceptance criteria, and edge cases.\n\n- Confirm no unresolved blockers remain.\n- Verify security and migration impacts are called out.\n- Approve to continue, or reject with specific revision notes.`,
  default: `Describe the goal for this step, what to inspect, and the expected output artifact.`,
} as const;

export function InstructionExampleButton({
  kind,
  currentValue,
  onInsert,
}: {
  kind: NodeDef["kind"]["type"];
  currentValue: string;
  onInsert: (example: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const example = kind === "approval"
    ? instructionExamples.approval
    : kind === "task"
      ? instructionExamples.task
      : instructionExamples.default;

  return (
    <Popover
      title="Example instruction"
      placement="top end"
      isOpen={open}
      onOpenChange={setOpen}
      className="w-90"
      trigger={<Button size="tiny" variant="quiet" icon={RiLightbulbLine}>Example</Button>}
    >
      <div className="flex flex-col gap-3">
        <p className="text-caption font-normal text-pretty text-ink-soft">
          Instructions explain what to do at this step. Put hard rules or do-nots in Instruction constraints below.
        </p>
        <pre className="whitespace-pre-wrap rounded-card border border-line bg-ground/70 p-3 font-sans text-caption font-normal leading-relaxed text-ink">
          {example}
        </pre>
        <div className="flex justify-end gap-2">
          <Button size="tiny" variant="quiet" onPress={() => setOpen(false)}>
            Close
          </Button>
          <Button
            size="tiny"
            variant="secondary"
            onPress={() => {
              onInsert(currentValue.trim() ? `${currentValue.trimEnd()}\n\n${example}` : example);
              setOpen(false);
            }}
          >
            {currentValue.trim() ? "Append example" : "Use example"}
          </Button>
        </div>
      </div>
    </Popover>
  );
}
