import * as icmApi from "../../api";
import { readable } from "../../fields";
import type { ActorProfile, ManagedTask, ReconcileTaskAction, RunDetailDto } from "../../types";
import { ActionError, ActorFields, useDialogAction, type useActor } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import type { PanelAction } from "./taskPatch";

/** Settles a task whose step was sent back after the task had started. */
export function ReconcileTaskDialog({ workspaceId, run, task, decision, actors, actor, page, onClose }: {
  workspaceId: string;
  run: RunDetailDto;
  task: ManagedTask;
  decision: ReconcileTaskAction;
  actors: ActorProfile[];
  actor: ReturnType<typeof useActor>;
  /** The page this opens over. */
  page: PanelAction;
  onClose: () => void;
}) {
  const action = useDialogAction(page);
  const actorId = actor.actorId.trim();
  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="small">
      <DialogHeader title={`${readable(decision)} Managed Task`} description={task.meta.title} />
      <DialogBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <ActorFields actors={actors} actor={actor} disabled={action.busy} />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={action.busy} onPress={onClose}>Close</Button>
        <Button
          variant="primary"
          isDisabled={action.busy || !actorId}
          onPress={async () => {
            const ok = await action.perform(() => icmApi.reconcileTask(
              workspaceId, run.id, task.meta.id, { action: decision, actor_id: actorId }, { work_item_id: run.work_item_id },
            ));
            if (ok) onClose();
          }}
        >
          {decision === "cancel" ? "Cancel Task" : readable(decision)}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
