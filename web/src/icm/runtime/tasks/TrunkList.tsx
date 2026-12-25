import { useState } from "react";
import type { ActorProfile, IntegrateMode, RunDetailDto, TrunkState } from "../../types";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { DeliveryModal, webUrl } from "./DeliveryModal";
import { RunCheckButton } from "./RunCheckButton";
import type { PanelAction } from "./taskPatch";
import { TrunkCheckDetails } from "./TrunkCheckDetails";
import { adviceId, checkAdvice, checkOf, integrationBlocker } from "./trunkChecks";
import { TrunkCheckStatus } from "./TrunkCheckStatus";

/** The branches that collect this run's merged tasks, and how each was delivered. */
export function TrunkList({ workspaceId, run, actors, action }: {
  workspaceId: string;
  run: RunDetailDto;
  actors: ActorProfile[];
  action: PanelAction;
}) {
  const [delivery, setDelivery] = useState<{ trunk: TrunkState; mode: IntegrateMode } | null>(null);
  const trunks = Object.values(run.execution_state.trunks);
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="text-title text-ink">Delivery / Trunk Integration</h3>
      {!trunks.length && (
        <p className="text-compact font-normal text-ink-soft">No delivery trunks have been created.</p>
      )}
      {trunks.map((trunk) => {
        const isBlocked = integrationBlocker(run, trunk) !== null;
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
              <dt className="text-ink-soft">PR handoff</dt>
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
            <div className="flex flex-wrap gap-2">
              <RunCheckButton workspaceId={workspaceId} run={run} trunk={trunk} action={action} />
              <Button
                variant="secondary"
                aria-describedby={checkAdvice(run, trunk) ? adviceId(run, trunk) : undefined}
                size="small"
                isDisabled={action.busy || trunk.integrated || isBlocked}
                onPress={() => setDelivery({ trunk, mode: "merge" })}
              >
                Integrate (Merge)
              </Button>
              <Button
                variant="secondary"
                aria-describedby={checkAdvice(run, trunk) ? adviceId(run, trunk) : undefined}
                size="small"
                isDisabled={action.busy || isBlocked}
                onPress={() => setDelivery({ trunk, mode: "pr_export" })}
              >
                Record PR Handoff
              </Button>
            </div>
          </article>
        );
      })}
      {delivery && (
        <DeliveryModal
          selection={delivery}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          action={action}
          onClose={() => setDelivery(null)}
        />
      )}
    </section>
  );
}
