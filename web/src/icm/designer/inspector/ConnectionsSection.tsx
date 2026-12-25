import { RiLinksLine } from "@remixicon/react";
import type { EdgeDef, NodeDef } from "../../types";
import { EdgeRow } from "./EdgeRow";
import { Section } from "./Section";

/** The connections of a node without branches of its own: Start, End, a task or an approval. */
export function ConnectionsSection({ node, connections, nodes, onEditEdge }: {
  node: NodeDef;
  connections: EdgeDef[];
  nodes: NodeDef[];
  onEditEdge: (edge: EdgeDef) => void;
}) {
  const kind = node.kind.type;
  const isStart = kind === "start";
  const isEnd = kind === "end";

  return (
    <Section
      title={isStart ? "Next steps" : isEnd ? "Incoming" : "Connections"}
      description={
        isStart
          ? "Where runs go immediately after starting. Click a connection to edit its label or condition."
          : isEnd
            ? "Paths that finish at this End node."
            : "Incoming and outgoing edges. Click any connection to edit its condition, label, or priority."
      }
    >
      {!connections.length ? (
        <div className="flex items-center gap-2.5 rounded-card border border-dashed border-line px-3.5 py-3 text-caption font-normal text-ink-soft">
          <RiLinksLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
          <span>
            {isStart
              ? "Use the + button below Start or drag its handle to connect the first step."
              : isEnd
                ? "Connect a step's bottom handle into End to finish that path."
                : "Drag between node handles on the canvas to connect this node."}
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {connections.map((edge) => (
            <EdgeRow
              key={edge.id}
              edge={edge}
              outgoing={edge.from === node.id}
              nodes={nodes}
              showCondition={edge.from === node.id}
              onClick={() => onEditEdge(edge)}
            />
          ))}
        </div>
      )}
    </Section>
  );
}
