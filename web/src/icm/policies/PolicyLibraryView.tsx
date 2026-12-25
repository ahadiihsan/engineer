import { useState } from "react";
import { RiRefreshLine, RiShieldLine, RiTeamLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { EmptyState } from "@/ds/EmptyState";
import { Tabs } from "@/ds/Tabs";
import { ActorsTab } from "./ActorsTab";
import { PoliciesTab } from "./PoliciesTab";
import { useActorDirectory } from "./useActorDirectory";
import { usePolicyLibrary } from "./usePolicyLibrary";

type ViewTab = "policies" | "actors";

export function PolicyLibraryView({ workspaceId }: { workspaceId: string }) {
  const hasWorkspace = Boolean(workspaceId);
  const [activeTab, setActiveTab] = useState<ViewTab>("policies");
  const library = usePolicyLibrary(workspaceId);
  const directory = useActorDirectory(workspaceId);

  const handleRefreshAll = () => {
    library.handleRefresh();
    void directory.refreshActors();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Top Header */}
      <header className="shrink-0 px-6 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="text-title text-ink">
              Context Policies &amp; Actors
            </h1>
            <p className="text-compact font-normal text-ink-soft">
              Reusable context policy definitions, immutable hard exclusions, and local actor provenance for{" "}
              <span dir="ltr" className="font-mono text-caption text-ink">
                {workspaceId || "Global library"}
              </span>
              .
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            icon={RiRefreshLine}
            isDisabled={library.loadingPolicies || directory.loadingActors || library.busyPolicy || directory.savingActors}
            onPress={handleRefreshAll}
          >
            Refresh
          </Button>
        </div>
      </header>

      <Tabs<ViewTab>
        label="Policy library sections"
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          {
            id: "policies",
            label: "Context Policies",
            icon: RiShieldLine,
            count: library.policies.length,
            content: <PoliciesTab library={library} />,
          },
          {
            id: "actors",
            label: hasWorkspace ? "Participants & Roles (actors.yaml)" : "Participants & Roles (requires workspace)",
            icon: RiTeamLine,
            count: directory.actors.length,
            content: hasWorkspace ? <ActorsTab directory={directory} /> : (
              <EmptyState title="Participants & roles need a workspace" icon={RiTeamLine}>
                Actors are kept in a workspace’s actors.yaml. Open a workspace to edit them.
              </EmptyState>
            ),
          },
        ]}
      />
    </div>
  );
}
