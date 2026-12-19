import { useState } from "react";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { WorkflowDesigner } from "./designer/WorkflowDesigner";
import { PolicyLibraryView } from "./policies/PolicyLibraryView";
import { RunBoardView } from "./runtime/RunBoardView";

const views = [
  { id: "runs", label: "Runs", Component: RunBoardView },
  { id: "designer", label: "Workflow Designer", Component: WorkflowDesigner },
  { id: "policies", label: "Context Policies", Component: PolicyLibraryView },
] as const;

export default function IcmWorkspaceView({ workspaceId }: { workspaceId: string }) {
  const [visited, setVisited] = useState<Set<string>>(() => new Set(["runs"]));

  if (!workspaceId) return <p className="grid flex-1 place-items-center p-4 text-body-regular text-text-secondary">Add a workspace to use ICM.</p>;
  return (
    <Tabs aria-label="ICM workspace" defaultSelectedKey="runs" className="flex min-h-0 flex-1 flex-col"
      onSelectionChange={(key) => setVisited((previous) => previous.has(String(key)) ? previous : new Set([...previous, String(key)]))}>
      <TabList aria-label="ICM" wrap className="shrink-0 border-b border-separator-border bg-background-primary-default px-3">
        {views.map(({ id, label }) => <Tab key={id} id={id}>{label}</Tab>)}
      </TabList>
      {views.map(({ id, Component }) => (
        <TabPanel key={id} id={id} shouldForceMount={visited.has(id)} className="flex min-h-0 flex-1 flex-col overflow-hidden inert:hidden">
          <Component key={workspaceId} workspaceId={workspaceId} />
        </TabPanel>
      ))}
    </Tabs>
  );
}
