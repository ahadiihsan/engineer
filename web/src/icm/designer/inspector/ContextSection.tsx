import { Button } from "@/ds/Button";
import { Choice, Lines, TipLabel } from "../../fields";
import type { NodeDef, PolicySummary, WorkspaceCatalogDto } from "../../types";
import { PolicyReferences } from "./PolicyReferences";
import { Section } from "./Section";
import { Sources } from "./Sources";
import { SwitchWithTip } from "./SwitchWithTip";
import { TargetRules } from "./TargetRules";

export function ContextSection({ node, nodes, upstreamNodes, policies, catalog, onChange, onPreview }: {
  node: NodeDef;
  nodes: NodeDef[];
  upstreamNodes: NodeDef[];
  policies: PolicySummary[];
  catalog?: WorkspaceCatalogDto | null;
  onChange: (patch: Partial<NodeDef>) => void;
  onPreview: () => void;
}) {
  const { context } = node;
  const setContext = (patch: Partial<NodeDef["context"]>) => onChange({ context: { ...context, ...patch } });

  return (
    <Section
      title="Context"
      description="Controls what files, rules, and session isolation this step starts with. Attached context policies merge automatically with the local rules below."
    >
      <SwitchWithTip
        isSelected={context.fresh_session}
        onChange={(fresh_session) => setContext({ fresh_session })}
        label="Fresh session"
        tip="When enabled, each attempt starts a clean agent session with only this step's context and no leftover chat history from earlier steps."
        description={
          context.fresh_session
            ? "Starts a brand-new isolated session for every attempt."
            : "Allows reusing prior session context instead of starting clean."
        }
      />
      <Choice<NodeDef["context"]["drift_policy"]>
        label="Drift policy"
        tip="Applies to sources using 'Live with hash check'. Determines what happens if a mounted or referenced file changes after this step begins."
        value={context.drift_policy}
        options={[
          ["warn_and_continue", "Warn and continue", "Logs a warning and keeps running if a live source file changes mid-step."],
          ["block_until_refreshed", "Block until refreshed", "Stops the step until the context snapshot is refreshed."],
        ]}
        onChange={(drift_policy) => setContext({ drift_policy })}
      />
      <PolicyReferences policies={policies} refs={context.policy_refs} onChange={(policy_refs) => setContext({ policy_refs })} />
      <Sources
        label="Mount"
        addLabel="Add mount"
        tip="Files actively loaded into the step's inputs. If the same source appears in both Mount and Reference, Mount wins."
        description="Primary files loaded directly into this step (merged with policy mounts)."
        sources={context.mount}
        onChange={(mount) => setContext({ mount })}
        upstreamNodes={upstreamNodes}
        allNodes={nodes}
      />
      <Sources
        label="Reference"
        addLabel="Add reference"
        tip="Read-only background material the step may consult on demand. Excluded by policy or overridden if also mounted."
        description="Read-only background docs allowed for reference (merged with policy references)."
        sources={context.reference}
        onChange={(reference) => setContext({ reference })}
        upstreamNodes={upstreamNodes}
        allNodes={nodes}
      />
      <Lines
        label={
          <TipLabel
            text="Excluded patterns"
            tip="Glob patterns hidden from this step even if matched by mounts or references. Merged with policy excludes; policy hard-excludes always apply."
          />
        }
        hint="One glob pattern per line (e.g., secrets/**)"
        value={context.exclude}
        onChange={(exclude) => setContext({ exclude })}
      />
      <TargetRules targets={node.targets} catalog={catalog} onChange={(targets) => onChange({ targets })} />
      <Button size="small" variant="secondary" onPress={onPreview}>Preview Context</Button>
    </Section>
  );
}
