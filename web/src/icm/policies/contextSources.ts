import type { ContextSource, ResourceResolutionMode } from "../types";

export type SourceKind = ContextSource["kind"];

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  workspace_file: "WorkspaceFile",
  work_item_file: "WorkItemFile",
  node_artifact: "NodeArtifact",
  repo_file: "RepoFile",
  inline_note: "InlineNote",
};

export const EDITABLE_SOURCE_KINDS: SourceKind[] = [
  "workspace_file",
  "work_item_file",
  "node_artifact",
  "repo_file",
];

export function normalizeSource(source: ContextSource): ContextSource {
  const mode: ResourceResolutionMode = source.resolution_mode ?? "live_with_hash_check";
  switch (source.kind) {
    case "workspace_file":
      return { kind: "workspace_file", path: source.path, resolution_mode: mode };
    case "work_item_file":
      return { kind: "work_item_file", path: source.path, resolution_mode: mode };
    case "node_artifact":
      return {
        kind: "node_artifact",
        node_id: source.node_id,
        path: source.path,
        resolution_mode: mode,
      };
    case "repo_file":
      return {
        kind: "repo_file",
        repo: source.repo,
        path: source.path,
        resolution_mode: mode,
      };
    case "inline_note":
      return {
        kind: "inline_note",
        name: source.name,
        content: source.content,
        resolution_mode: mode,
      };
  }
}

/** Changes the kind of a source and keeps the fields that both kinds have. */
export function convertSourceKind(prev: ContextSource, nextKind: SourceKind): ContextSource {
  const mode: ResourceResolutionMode = prev.resolution_mode ?? "live_with_hash_check";
  const prevPath = "path" in prev ? prev.path : "";
  const prevNodeId = prev.kind === "node_artifact" ? prev.node_id : "";
  const prevRepo = prev.kind === "repo_file" ? prev.repo : "";

  switch (nextKind) {
    case "workspace_file":
      return { kind: "workspace_file", path: prevPath, resolution_mode: mode };
    case "work_item_file":
      return { kind: "work_item_file", path: prevPath, resolution_mode: mode };
    case "node_artifact":
      return {
        kind: "node_artifact",
        node_id: prevNodeId,
        path: prevPath,
        resolution_mode: mode,
      };
    case "repo_file":
      return {
        kind: "repo_file",
        repo: prevRepo,
        path: prevPath,
        resolution_mode: mode,
      };
    case "inline_note":
      return {
        kind: "inline_note",
        name: prev.kind === "inline_note" ? prev.name : "",
        content: prev.kind === "inline_note" ? prev.content : "",
        resolution_mode: mode,
      };
  }
}
