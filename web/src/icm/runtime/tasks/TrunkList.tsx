import type { ActorProfile, RunDetailDto } from "../../types";
import { Tag } from "@/ds/Tag";
import { webUrl } from "./DeliveryModal";
import type { PanelAction } from "./taskPatch";
import { TrunkActions } from "./TrunkActions";
import { TrunkCheckDetails } from "./TrunkCheckDetails";
import { checkOf } from "./trunkChecks";
import { TrunkCheckStatus } from "./TrunkCheckStatus";

/** The branches that collect this run's merged tasks, and how each was delivered. */
export function TrunkList({ workspaceId, run, actors, action }: {
  workspaceId: string;
  run: RunDetailDto;
  actors: ActorProfile[];
  action: PanelAction;
}) {
  const trunks = Object.values(run.execution_state.trunks);
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="text-title text-ink">Delivery</h3>
      {!trunks.length && (
        <p className="text-compact font-normal text-ink-soft">Nothing to deliver yet. Merged tasks are collected here.</p>
      )}
      {trunks.map((trunk) => {
        const link = trunk.handoff_pr_url && webUrl(trunk.handoff_pr_url);
        return (
          <article key={trunk.repo} className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-label text-ink">{trunk.repo}</h4>
              <Tag tone={trunk.integrated ? "soft" : "outline"}>
                {trunk.integrated ? "Integrated" : "Pending integration"}
              </Tag>
              {!trunk.integrated && <TrunkCheckStatus check={checkOf(run, trunk)} />}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-compact font-normal">
              <dt className="text-ink-soft">Base branch</dt>
              <dd className="break-all font-mono text-ink">{trunk.base_branch}</dd>
              <dt className="text-ink-soft">Trunk branch</dt>
              <dd className="break-all font-mono text-ink">{trunk.trunk_branch}</dd>
              <dt className="text-ink-soft">Merged tasks</dt>
              <dd className="break-all text-ink">{trunk.merged_tasks.join(", ") || "None"}</dd>
              <dt className="text-ink-soft">Pull request</dt>
              <dd className="break-all text-ink">
                {link ? (
                  <a href={link} target="_blank" rel="noreferrer" className="text-ink underline">
                    {trunk.handoff_pr_url}
                  </a>
                ) : (
                  trunk.handoff_pr_url || "None"
                )}
              </dd>
            </dl>
            <TrunkCheckDetails run={run} trunk={trunk} />
            <TrunkActions workspaceId={workspaceId} run={run} trunk={trunk} actors={actors} action={action} />
          </article>
        );
      })}
    </section>
  );
}
