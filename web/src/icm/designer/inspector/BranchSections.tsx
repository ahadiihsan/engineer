import { RiErrorWarningLine, RiGitForkLine } from "@remixicon/react";
import type { EdgeDef, NodeDef } from "../../types";
import { EdgeRow } from "./EdgeRow";
import type { NodeConnections } from "./inspectorModel";
import { Section } from "./Section";

interface BranchSectionsProps {
  links: NodeConnections;
  nodes: NodeDef[];
  onEditEdge: (edge: EdgeDef) => void;
}

function IncomingSection({ description, links: { incomingEdges }, nodes, onEditEdge }: BranchSectionsProps & { description: string }) {
  return (
    <Section
      title="Incoming"
      description={description}
    >
      {!incomingEdges.length ? (
        <p className="rounded-card border border-dashed border-line px-3.5 py-3 text-caption font-normal text-ink-soft">
          Drag from an earlier node's bottom handle to connect it here.
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {incomingEdges.map((edge) => (
            <EdgeRow key={edge.id} edge={edge} outgoing={false} nodes={nodes} onClick={() => onEditEdge(edge)} />
          ))}
        </div>
      )}
    </Section>
  );
}

export function DecisionSections({ links, nodes, onEditEdge }: BranchSectionsProps) {
  const { orderedDecisionBranches } = links;
  const decisionHasDefault = orderedDecisionBranches.some((edge) => edge.is_default);

  return (
    <>
      <Section
        title="Branches"
        description="Evaluated top to bottom by priority. Only the first matching branch runs — click any branch to edit its condition, priority, or Default fallback."
      >
        {!orderedDecisionBranches.length ? (
          <div className="flex items-start gap-2.5 rounded-card border border-dashed border-fail/60 bg-fail/3 px-3.5 py-3 text-caption font-normal text-fail">
            <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>Connect 2 or more outgoing branches from this Decision, then click each one to set its condition or mark a Default fallback.</span>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {!decisionHasDefault && (
              <div className="mb-1 flex items-start gap-2 rounded-card border border-line bg-ink/6 px-3 py-2 text-caption font-normal text-ink">
                <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>No Default fallback set. If none of these branches match at runtime, this Decision will fail.</span>
              </div>
            )}
            {orderedDecisionBranches.map((edge, index) => (
              <EdgeRow
                key={edge.id}
                edge={edge}
                outgoing
                nodes={nodes}
                orderBadge={edge.is_default ? "Else" : `#${index + 1}`}
                showCondition
                onClick={() => onEditEdge(edge)}
              />
            ))}
          </div>
        )}
      </Section>
      <IncomingSection description="Steps that route into this Decision." links={links} nodes={nodes} onEditEdge={onEditEdge} />
    </>
  );
}

export function SplitSections({ links, nodes, onEditEdge }: BranchSectionsProps) {
  const { outgoingEdges } = links;

  return (
    <>
      <Section
        title="Parallel branches"
        description="Every matching branch starts at the same time. Click a branch to add a condition, or leave it as Always runs."
      >
        {!outgoingEdges.length ? (
          <div className="flex items-start gap-2.5 rounded-card border border-dashed border-line px-3.5 py-3 text-caption font-normal text-ink-soft">
            <RiGitForkLine aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-soft" />
            <span>Use the + button below Split or drag its bottom handle to 2+ steps to run them in parallel. Add a Join later if you need to wait for them.</span>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {outgoingEdges.length === 1 && (
              <p className="mb-1 rounded-card border border-line bg-ground/65 px-3 py-2 text-caption font-normal text-ink-soft">
                Only 1 branch connected so far. Connect another outgoing branch to run steps in parallel.
              </p>
            )}
            {outgoingEdges.map((edge) => (
              <EdgeRow
                key={edge.id}
                edge={edge}
                outgoing
                nodes={nodes}
                showCondition
                onClick={() => onEditEdge(edge)}
              />
            ))}
          </div>
        )}
      </Section>
      <IncomingSection description="Steps that trigger this Split." links={links} nodes={nodes} onEditEdge={onEditEdge} />
    </>
  );
}

export function JoinSections({ links: { incomingEdges, outgoingEdges }, nodes, onEditEdge }: BranchSectionsProps) {
  return (
    <>
      <Section
        title="Waiting for"
        description="Parallel branches feeding into this Join."
      >
        {!incomingEdges.length ? (
          <p className="rounded-card border border-dashed border-line px-3.5 py-3 text-caption font-normal text-ink-soft">
            Connect 2+ parallel branches into the top of this Join.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {incomingEdges.map((edge) => (
              <EdgeRow key={edge.id} edge={edge} outgoing={false} nodes={nodes} onClick={() => onEditEdge(edge)} />
            ))}
          </div>
        )}
      </Section>
      <Section
        title="After merge"
        description="Where the run continues once the Merge rule is satisfied."
      >
        {!outgoingEdges.length ? (
          <p className="rounded-card border border-dashed border-line px-3.5 py-3 text-caption font-normal text-ink-soft">
            Use the + button below Join to add the next step after merging.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {outgoingEdges.map((edge) => (
              <EdgeRow key={edge.id} edge={edge} outgoing nodes={nodes} showCondition onClick={() => onEditEdge(edge)} />
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
