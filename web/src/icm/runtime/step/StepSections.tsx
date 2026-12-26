import { RiCheckboxBlankLine, RiCheckboxFill } from "@remixicon/react";
import { useThemeMode } from "@/src/utils/theme";
import { RichMarkdown } from "../../../components/RichMarkdown";
import { readable } from "../../fields";
import type { ApprovalRecord } from "../../types";
import { ActorFields } from "../runActions";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import type { Step } from "./useStep";

export function StepChecklist({ step, canTick }: { step: Step; canTick: boolean }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-compact font-semibold text-ink">Checklist</h3>
      <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
        {step.execution.internal_tasks.map((task) => {
          const done = task.status === "done";
          return (
            <li key={task.id}>
              <button
                type="button"
                disabled={!canTick || step.action.busy}
                onClick={() => void step.updateTask(task.id, done ? "pending" : "done")}
                className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-start text-compact font-normal transition-colors hover:bg-ground/60 disabled:cursor-default"
              >
                {done ? (
                  <RiCheckboxFill aria-hidden className="size-4 shrink-0 text-ink" />
                ) : (
                  <RiCheckboxBlankLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
                )}
                <span className={cx("flex-1", done ? "text-ink-soft line-through" : "text-ink")}>{task.title}</span>
                {task.status === "skipped" && <Tag tone="outline">Skipped</Tag>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface ReplyProps {
  step: Step;
  asksActor: boolean;
  reply: string;
  onReplyChange: (reply: string) => void;
}

/** The decisions made so far and, while the agent waits for a person, the reply box. */
export function StepConversation(props: ReplyProps) {
  const { step } = props;
  const theme = useThemeMode();
  const isWaiting = step.execution.status === "waiting_human";
  const decisions = step.context?.decisions ?? "";
  return (
    <section className="flex flex-col gap-3 rounded-card border border-line bg-ground/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-compact font-semibold text-ink">{isWaiting ? "Input requested" : "Notes & decisions"}</h3>
        {isWaiting && <Tag tone="strong">Needs input</Tag>}
      </div>
      {decisions.trim() && (
        <div className="rounded-control border border-line bg-surface p-3.5 text-compact font-normal">
          <RichMarkdown content={decisions} theme={theme} />
        </div>
      )}
      {isWaiting && <ReplyForm {...props} />}
    </section>
  );
}

function ReplyForm({ step, asksActor, reply, onReplyChange }: ReplyProps) {
  const { busy } = step.action;
  return (
    <div className="flex flex-col gap-2">
      <TextField
        aria-label="Your reply"
        placeholder="Write your reply…"
        size="small"
        rows={3}
        value={reply}
        onChange={onReplyChange}
        isDisabled={busy}
      />
      {asksActor && <ActorFields actors={step.actors} actor={step.actor} disabled={busy} />}
      <div className="flex justify-end">
        <Button
          variant="primary"
          size="small"
          isDisabled={busy || !reply.trim() || !step.actorId}
          onPress={async () => { if (await step.reply(reply)) onReplyChange(""); }}
        >
          Send reply
        </Button>
      </div>
    </div>
  );
}

export function ReviewHistory({ approvals }: { approvals: ApprovalRecord[] }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-compact font-semibold text-ink">Review history</h3>
      <ul className="flex flex-col gap-1.5">
        {approvals.map((item, index) => (
          <li key={index} className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-ground/40 px-3 py-2 text-caption font-normal">
            <Tag tone={item.decision.decision === "approved" ? "soft" : "fail"}>{readable(item.decision.decision)}</Tag>
            <span className="font-medium text-ink">{item.actor_id}</span>
            {item.comment && <span className="text-ink-soft">— {item.comment}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
