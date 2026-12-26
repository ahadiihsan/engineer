import { useState } from "react";
import type { ActorProfile, IntegrateMode, RunDetailDto, TrunkState } from "../../types";
import { Button } from "@/ds/Button";
import { DeliveryModal } from "./DeliveryModal";
import { RunCheckButton } from "./RunCheckButton";
import type { PanelAction } from "./taskPatch";
import { adviceId, checkAdvice, integrationBlocker } from "./trunkChecks";

/** Checking and delivering the code of a trunk. Once the run is over, what comes next stands out. */
export function TrunkActions({ workspaceId, run, trunk, actors, action }: {
  workspaceId: string;
  run: RunDetailDto;
  trunk: TrunkState;
  actors: ActorProfile[];
  action: PanelAction;
}) {
  const [mode, setMode] = useState<IntegrateMode | null>(null);
  const isBlocked = integrationBlocker(run, trunk) !== null;
  const isDue = run.status === "completed" && !trunk.integrated && trunk.merged_tasks.length > 0;
  const describedBy = checkAdvice(run, trunk) ? adviceId(run, trunk) : undefined;
  return (
    <div className="flex flex-wrap gap-2">
      <RunCheckButton workspaceId={workspaceId} run={run} trunk={trunk} action={action} isNext={isDue && isBlocked} />
      <Button
        size="small"
        variant={isDue && !isBlocked ? "primary" : "secondary"}
        aria-describedby={describedBy}
        isDisabled={action.busy || trunk.integrated || isBlocked}
        onPress={() => setMode("merge")}
      >
        Integrate
      </Button>
      <Button
        size="small"
        variant="secondary"
        aria-describedby={describedBy}
        isDisabled={action.busy || isBlocked}
        onPress={() => setMode("pr_export")}
      >
        Record pull request
      </Button>
      {mode && (
        <DeliveryModal
          selection={{ trunk, mode }}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          page={action}
          onClose={() => setMode(null)}
        />
      )}
    </div>
  );
}
