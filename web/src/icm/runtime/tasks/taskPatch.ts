import * as icmApi from "../../api";
import type { UpdateManagedTaskRequest } from "../../types";
import type { useRunAction } from "../runActions";

export type PanelAction = ReturnType<typeof useRunAction>;
/** Saves changed fields of one task. Resolves to whether they were saved. */
export type TaskPatch = (fields: UpdateManagedTaskRequest) => Promise<boolean>;

export function taskPatch(action: PanelAction, { workspaceId, runId, taskId, workItemId }: {
  workspaceId: string; runId: string; taskId: string; workItemId: string;
}): TaskPatch {
  return (fields) => action.perform(() =>
    icmApi.updateTask(workspaceId, runId, taskId, fields, { work_item_id: workItemId }));
}
