import { useState } from "react";
import type { IntegrateMode, TrunkState } from "../../types";
import { DeliveryModal } from "../tasks/DeliveryModal";
import { RunCheckButton } from "../tasks/RunCheckButton";
import { TrunkCheckDetails } from "../tasks/TrunkCheckDetails";
import { adviceId, checkAdvice, checkOf, integrationBlocker } from "../tasks/trunkChecks";
import { TrunkCheckStatus } from "../tasks/TrunkCheckStatus";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import type { Step } from "./useStep";

/** The Delivery step's branches: merge each into its base, or record the pull request it went to. */
export function TrunkIntegration({ step }: { step: Step }) {
  const { workspaceId, run, actors, action } = step;
  const [selection, setSelection] = useState<{ trunk: TrunkState; mode: IntegrateMode } | null>(null);
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="text-compact font-semibold text-ink">Trunk integration</h3>
      <div className="flex flex-col gap-2">
        {Object.values(run.execution_state.trunks).map((trunk) => (
          <div key={trunk.repo} className="flex flex-col gap-2.5 rounded-card border border-line bg-ground/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-compact font-semibold text-ink">{trunk.repo}</span>
                <span className="truncate font-mono text-caption font-normal text-ink-soft">
                  {trunk.trunk_branch} → {trunk.base_branch}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={trunk.integrated ? "soft" : "outline"}>
                  {trunk.integrated ? "Integrated" : "Pending integration"}
                </Tag>
                {!trunk.integrated && <TrunkCheckStatus check={checkOf(run, trunk)} />}
              </div>
            </div>
            <TrunkCheckDetails run={run} trunk={trunk} />
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption font-normal text-ink-soft">
              <span>
                Merged tasks: {trunk.merged_tasks.length > 0 ? trunk.merged_tasks.join(", ") : "None"}
                {trunk.handoff_pr_url ? ` · PR: ${trunk.handoff_pr_url}` : ""}
              </span>
              <div className="flex flex-wrap gap-2">
                <RunCheckButton workspaceId={workspaceId} run={run} trunk={trunk} action={action} />
                <Button
                  size="small"
                  variant="secondary"
                  aria-describedby={checkAdvice(run, trunk) ? adviceId(run, trunk) : undefined}
                  isDisabled={action.busy || trunk.integrated || integrationBlocker(run, trunk) !== null}
                  onPress={() => setSelection({ trunk, mode: "merge" })}
                >
                  Integrate (Merge)
                </Button>
                <Button
                  size="small"
                  variant="secondary"
                  aria-describedby={checkAdvice(run, trunk) ? adviceId(run, trunk) : undefined}
                  isDisabled={action.busy || integrationBlocker(run, trunk) !== null}
                  onPress={() => setSelection({ trunk, mode: "pr_export" })}
                >
                  Record PR Handoff
                </Button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {selection && (
        <DeliveryModal
          selection={selection}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          action={action}
          onClose={() => setSelection(null)}
        />
      )}
    </section>
  );
}
