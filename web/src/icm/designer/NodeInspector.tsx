import { useState } from "react";
import { RiDeleteBinLine } from "@remixicon/react";
import type {
  ActorProfile,
  EdgeDef,
  NodeDef,
  PolicySummary,
  WorkspaceCatalogDto,
} from "../types";
import { ArtifactsSection } from "./inspector/ArtifactsSection";
import { DecisionSections, JoinSections, SplitSections } from "./inspector/BranchSections";
import { ConnectionsSection } from "./inspector/ConnectionsSection";
import { ContextSection } from "./inspector/ContextSection";
import { DetailsSection } from "./inspector/DetailsSection";
import { ExecutionSection } from "./inspector/ExecutionSection";
import { GovernanceSection } from "./inspector/GovernanceSection";
import { InspectorHeader } from "./inspector/InspectorHeader";
import { getInspectorTabs, getNodeConnections, isRoutingKind } from "./inspector/inspectorModel";
import { MergeRuleSection } from "./inspector/MergeRuleSection";
import { ParticipationSection } from "./inspector/ParticipationSection";
import { OpenSectionContext } from "./inspector/Section";
import { TasksSection } from "./inspector/TasksSection";
import { getUpstreamNodes } from "./inspector/upstreamNodes";
import { Button } from "@/ds/Button";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Tabs } from "@/ds/Tabs";

export function NodeInspector({
  node,
  nodes,
  edges,
  policies,
  actors,
  catalog,
  boardGroups,
  onAddBoardGroup,
  onChange,
  onPreview,
  onRemove,
  onClose,
  onEditEdge,
}: {
  node: NodeDef;
  nodes: NodeDef[];
  edges: EdgeDef[];
  policies: PolicySummary[];
  actors: ActorProfile[];
  catalog?: WorkspaceCatalogDto | null;
  boardGroups?: string[];
  onAddBoardGroup?: (name: string) => void;
  onChange: (patch: Partial<NodeDef>) => void;
  onPreview: () => void;
  onRemove: () => void;
  onClose: () => void;
  onEditEdge: (edge: EdgeDef) => void;
}) {
  const fade = useScrollFade();
  const upstreamNodes = getUpstreamNodes(node.id, nodes, edges);
  const join = node.kind.type === "join" ? node.kind.policy : null;
  const kind = node.kind.type;
  const links = getNodeConnections(node, edges);
  const incomingForwardCount = links.incomingEdges.filter((edge) => edge.kind === "forward").length;
  const tabs = getInspectorTabs(node, links);

  const [openSection, setOpenSection] = useState<string>("Details");
  const activeTab = tabs.some((tab) => tab.id === openSection) ? openSection : "Details";

  const executionSettings = (
    <>
      <ContextSection
        node={node}
        nodes={nodes}
        upstreamNodes={upstreamNodes}
        policies={policies}
        catalog={catalog}
        onChange={onChange}
        onPreview={onPreview}
      />
      <ParticipationSection node={node} actors={actors} catalog={catalog} onChange={onChange} />
      <ExecutionSection node={node} onChange={onChange} />
      <ArtifactsSection node={node} nodes={nodes} upstreamNodes={upstreamNodes} onChange={onChange} />
      <TasksSection
        tasks={node.task_policy}
        allNodes={nodes}
        currentNodeId={node.id}
        onChange={(task_policy) => onChange({ task_policy })}
      />
      <GovernanceSection node={node} nodes={nodes} edges={edges} actors={actors} onChange={onChange} onEditEdge={onEditEdge} />
    </>
  );

  const sections = (
    <div className="relative min-h-0 flex-1 bg-surface">
      <OpenSectionContext.Provider value={activeTab}>
        <div onScroll={fade.onScroll} className="flex h-full flex-col overflow-y-auto">
          <DetailsSection node={node} boardGroups={boardGroups} onAddBoardGroup={onAddBoardGroup} onChange={onChange} />

          {join && (
            <MergeRuleSection
              join={join}
              incomingForwardCount={incomingForwardCount}
              onChange={(policy) => onChange({ kind: { type: "join", policy } })}
            />
          )}

          {kind === "decision" ? (
            <DecisionSections links={links} nodes={nodes} onEditEdge={onEditEdge} />
          ) : kind === "split" ? (
            <SplitSections links={links} nodes={nodes} onEditEdge={onEditEdge} />
          ) : kind === "join" ? (
            <JoinSections links={links} nodes={nodes} onEditEdge={onEditEdge} />
          ) : (
            <ConnectionsSection node={node} connections={links.connections} nodes={nodes} onEditEdge={onEditEdge} />
          )}

          {!isRoutingKind(kind) && executionSettings}
        </div>
      </OpenSectionContext.Provider>
      <ScrollFade progress={fade.progress} />
    </div>
  );

  return (
    <aside aria-label="Node inspector" className="flex min-h-0 w-full flex-col bg-surface">
      <InspectorHeader node={node} onClose={onClose} />

      <Tabs
        label="Inspector sections"
        tabs={tabs.map((tab) => ({ ...tab, content: sections }))}
        value={activeTab}
        onChange={(id) => {
          setOpenSection(id);
          fade.reset();
        }}
      />

      <footer className="flex shrink-0 items-center justify-between border-t border-line bg-surface px-5 py-3">
        <Button
          size="small"
          variant="quiet"
          icon={RiDeleteBinLine}
          className="text-ink-soft hover:bg-fail/8 hover:text-fail"
          onPress={onRemove}
        >
          Remove node
        </Button>
        <Button size="small" variant="secondary" onPress={onClose}>
          Done
        </Button>
      </footer>
    </aside>
  );
}
