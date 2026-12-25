import { TrunkActions } from "../tasks/TrunkActions";
import { TrunkCheckDetails } from "../tasks/TrunkCheckDetails";
import { checkOf } from "../tasks/trunkChecks";
import { TrunkCheckStatus } from "../tasks/TrunkCheckStatus";
import { Tag } from "@/ds/Tag";
import type { Step } from "./useStep";

/** The Delivery step's branches: merge each into its base, or record the pull request it went to. */
export function TrunkIntegration({ step }: { step: Step }) {
  const { workspaceId, run, actors, action } = step;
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
              <TrunkActions workspaceId={workspaceId} run={run} trunk={trunk} actors={actors} action={action} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
