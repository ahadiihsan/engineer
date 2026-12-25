import { useState } from "react";
import * as icmApi from "../../api";
import type { ActorProfile, ManagedTask, ReconciliationItem, RunDetailDto } from "../../types";
import { ActionError, ActorFields, useActor, type useRunAction } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { TextField } from "@/ds/TextField";

const SHOWN_AT_ONCE = 2;
const LABEL_LENGTH = 32;

/**
 * What a person has to settle before the run can go on, and the dialog to settle it. The decision
 * about a task that was sent back also settles its merged code, so that is only asked in the tasks.
 */
export function Reconciliation({ workspaceId, run, tasks, actors, action, onOpenTasks }: {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  actors: ActorProfile[];
  action: ReturnType<typeof useRunAction>;
  onOpenTasks: () => void;
}) {
  const [item, setItem] = useState<ReconciliationItem | null>(null);
  const [note, setNote] = useState("");
  const actor = useActor(workspaceId);
  const actorId = actor.actorId.trim();
  const undecided = tasks.filter(({ meta }) => meta.status === "reconciliation_required");
  const undecidedIds = new Set(undecided.map(({ meta }) => meta.id));
  const unresolved = run.reconciliation_items.filter(
    ({ resolved, task_id }) => !resolved && !(task_id && undecidedIds.has(task_id)),
  );
  const openCount = undecided.length + unresolved.length;
  return (
    <>
      {openCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-ink/6 px-4 py-2.5 text-compact font-normal text-ink sm:px-5">
          <span className="font-medium">Run reconciliation required ({openCount})</span>
          <div className="flex flex-wrap items-center gap-2">
            {undecided.length > 0 && (
              <Button variant="secondary" size="tiny" onPress={onOpenTasks}>View tasks ({undecided.length})</Button>
            )}
            {unresolved.slice(0, SHOWN_AT_ONCE).map((entry) => (
              <Button
                key={entry.id}
                variant="secondary"
                size="tiny"
                isDisabled={action.busy}
                onPress={() => { setNote(""); setItem(entry); }}
              >
                Resolve: {entry.description.slice(0, LABEL_LENGTH)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {item && (
        <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setItem(null); }} size="small">
          <DialogHeader title="Resolve Reconciliation" description={item.description} />
          <DialogBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} disabled={action.busy} />
            <TextField label="Resolution note" size="small" rows={3} value={note} onChange={setNote} isDisabled={action.busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" isDisabled={action.busy} onPress={() => setItem(null)}>Cancel</Button>
            <Button
              variant="primary"
              isDisabled={action.busy || !actorId}
              onPress={async () => {
                const ok = await action.perform(() => icmApi.resolveReconciliation(
                  workspaceId, run.id, item.id, { actor_id: actorId, note: note.trim() }, { work_item_id: run.work_item_id },
                ));
                if (ok) setItem(null);
              }}
            >
              Resolve
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </>
  );
}
