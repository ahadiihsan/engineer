import { useState } from "react";
import * as icmApi from "../../api";
import type { ActorProfile, IntegrateMode, RunDetailDto, TrunkState } from "../../types";
import { ActionError, ActorFields, useActor } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { TextField } from "@/ds/TextField";
import type { PanelAction } from "./taskPatch";

export function webUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

export function DeliveryModal({ selection, workspaceId, run, actors, action, onClose }: {
  workspaceId: string;
  run: RunDetailDto;
  actors: ActorProfile[];
  selection: { trunk: TrunkState; mode: IntegrateMode }; action: PanelAction; onClose: () => void;
}) {
  const { trunk, mode } = selection;
  const [url, setUrl] = useState(trunk.handoff_pr_url ?? "");
  const actor = useActor(workspaceId);
  const merge = mode === "merge";
  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="small">
      <DialogHeader
        title={merge ? "Integrate Trunk" : "Record PR Handoff"}
        description={merge ? `Merge ${trunk.trunk_branch} into ${trunk.base_branch} in ${trunk.repo}.` : `Record the pull request for ${trunk.trunk_branch}.`}
      />
      <DialogBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <ActorFields actor={actor} actors={actors} disabled={action.busy} />
        {!merge && <TextField label="Pull request URL" size="small" type="url" value={url} onChange={setUrl} isDisabled={action.busy} />}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onPress={onClose} isDisabled={action.busy}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={action.busy || !actor.actorId.trim() || (!merge && !webUrl(url.trim()))}
          onPress={async () => {
          const success = await action.perform(() => icmApi.integrateTrunk(workspaceId, run.id, trunk.repo, {
            mode, actor_id: actor.actorId.trim(), handoff_pr_url: merge ? null : webUrl(url.trim()),
          }, { work_item_id: run.work_item_id }));
          if (success) onClose();
        }}
        >{merge ? "Integrate (Merge)" : "Record PR Handoff"}</Button>
      </DialogFooter>
    </DialogFrame>
  );
}
