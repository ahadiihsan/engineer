import { useEffect, useState } from "react";
import * as icmApi from "../../api";
import type { ActorProfile, PolicySummary, WorkspaceCatalogDto } from "../../types";

/** What the inspector offers to pick from: policies, people and repositories. */
export function useEditorResources(workspaceId: string, setError: (message: string) => void) {
  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [actors, setActors] = useState<ActorProfile[]>([]);
  const [catalog, setCatalog] = useState<WorkspaceCatalogDto | null>(null);

  useEffect(() => {
    let active = true;
    const isGlobalOnly = !workspaceId || workspaceId === "__global__";
    Promise.allSettled([
      icmApi.listPolicies(isGlobalOnly ? "__global__" : workspaceId),
      isGlobalOnly ? Promise.resolve({ actors: [] }) : icmApi.getActors(workspaceId),
      isGlobalOnly ? Promise.resolve(null) : icmApi.getWorkspaceCatalog(workspaceId),
    ]).then(([contextPolicies, directory, wsCatalog]) => {
      if (!active) return;
      if (contextPolicies.status === "fulfilled") setPolicies(contextPolicies.value);
      if (directory.status === "fulfilled") setActors(directory.value.actors);
      if (wsCatalog.status === "fulfilled") setCatalog(wsCatalog.value);
      const failures = [contextPolicies, directory].filter((result) => result.status === "rejected");
      if (failures.length) setError(failures.map((result) => String(result.reason)).join("\n"));
    });
    return () => { active = false; };
  }, [workspaceId]);

  return { policies, actors, catalog };
}
