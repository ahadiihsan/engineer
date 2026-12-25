import { Button } from "@/ds/Button";
import * as icmApi from "../../api";
import type { RunDetailDto, TrunkState } from "../../types";
import type { PanelAction } from "./taskPatch";
import { canBeChecked, checkOf } from "./trunkChecks";

/** Starts the check of a trunk's current code. Not there when there is nothing to check, or no way to. */
export function RunCheckButton({ workspaceId, run, trunk, action, isNext }: {
  workspaceId: string;
  run: RunDetailDto;
  trunk: TrunkState;
  action: PanelAction;
  /** The code cannot go anywhere before this check. */
  isNext: boolean;
}) {
  if (!canBeChecked(run, trunk)) return null;
  const start = () => icmApi.checkTrunk(workspaceId, run.id, trunk.repo, { work_item_id: run.work_item_id });
  return (
    <Button
      size="small"
      variant={isNext ? "primary" : "secondary"}
      isDisabled={action.busy}
      isPending={checkOf(run, trunk) === "running"}
      onPress={() => void action.perform(start)}
    >
      Run check
    </Button>
  );
}
