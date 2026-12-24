import { useEffect, useState } from "react";
import * as icmApi from "../../api";
import type { RunDetailDto, RunLookupQuery } from "../../types";

/** A loaded document and the submitted version it belongs to, or why loading failed. */
export type ArtifactBody = { text: string; version: string } | { error: string };

/**
 * Loads the text of `paths` and reloads it whenever the run or the submitted version changes.
 * The previous text stays available, marked with its own version, until the new one arrives.
 */
export function useArtifactBodies({ workspaceId, run, nodeId, query, paths, version }: {
  workspaceId: string;
  run: RunDetailDto;
  nodeId: string;
  query: RunLookupQuery;
  paths: string[];
  version: string;
}) {
  const [bodies, setBodies] = useState<Record<string, ArtifactBody>>({});
  const pathKey = JSON.stringify(paths);

  useEffect(() => {
    let active = true;
    const store = (path: string, body: ArtifactBody) => {
      if (active) setBodies((prev) => ({ ...prev, [path]: body }));
    };
    for (const path of JSON.parse(pathKey) as string[]) {
      icmApi.getArtifact(workspaceId, run.id, nodeId, path, query).then(
        (text) => store(path, { text, version }),
        (err: unknown) => store(path, { error: err instanceof Error ? err.message : String(err) }),
      );
    }
    return () => { active = false; };
  }, [workspaceId, run, nodeId, query, pathKey, version]);

  return {
    bodies,
    setText: (path: string, text: string) =>
      setBodies((prev) => ({ ...prev, [path]: { text, version } })),
  };
}
