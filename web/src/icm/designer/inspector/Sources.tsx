import { TextField } from "@/ds/TextField";
import { Choice, InfoTip, Rows } from "../../fields";
import type { ContextSource, NodeDef, ResourceResolutionMode } from "../../types";
import { UpstreamArtifactPicker } from "./UpstreamArtifactPicker";

const sourceKinds: Array<readonly [ContextSource["kind"], string, string]> = [
  ["workspace_file", "Workspace file", "File inside the workspace directory."],
  ["work_item_file", "Work item file", "Artifact belonging to the current work item (brief, spec, etc.)."],
  ["node_artifact", "Node artifact", "Output produced by an earlier node in this run."],
  ["repo_file", "Repository file", "File inside a target git repository."],
  ["inline_note", "Inline note", "Short text written directly in this workflow step."],
];

function newSource(kind: ContextSource["kind"], resolution_mode: ResourceResolutionMode): ContextSource {
  switch (kind) {
    case "node_artifact": return { kind, resolution_mode, node_id: "", path: "" };
    case "repo_file": return { kind, resolution_mode, repo: "", path: "" };
    case "inline_note": return { kind, resolution_mode, name: "", content: "" };
    default: return { kind, resolution_mode, path: "" };
  }
}

export function Sources({
  label,
  tip,
  description,
  addLabel,
  sources,
  onChange,
  upstreamNodes,
  allNodes,
}: {
  label: string;
  tip: string;
  description: string;
  addLabel: string;
  sources: ContextSource[];
  onChange: (sources: ContextSource[]) => void;
  upstreamNodes: NodeDef[];
  allNodes: NodeDef[];
}) {
  return (
    <Rows
      label={label}
      labelExtra={<InfoTip text={tip} label={`About ${label}`} />}
      description={description}
      addLabel={addLabel}
      itemLabel={(source, index) => (
        source.kind === "inline_note"
          ? (source.name.trim() || `Inline note #${index + 1}`)
          : (source.path.trim() || `${label} #${index + 1}`)
      )}
      items={sources}
      onChange={onChange}
      create={() => newSource("workspace_file", "live_with_hash_check")}
    >
      {(source, update) => (
        <>
          <Choice
            label="Source"
            tip="Where Engineer loads this file or note from: workspace, work item, an upstream node's artifact, a target repo, or inline text."
            value={source.kind}
            options={sourceKinds}
            onChange={(kind) => update(newSource(kind, source.resolution_mode ?? "live_with_hash_check"))}
          />
          {source.kind === "node_artifact" ? (
            <UpstreamArtifactPicker
              upstreamNodes={upstreamNodes}
              allNodes={allNodes}
              nodeId={source.node_id}
              path={source.path}
              pathLabel="Path"
              onChange={({ node_id, path }) => update({ ...source, node_id, path })}
            />
          ) : (
            <>
              {source.kind === "repo_file" && (
                <TextField
                  label="Repository"
                  size="small"
                  value={source.repo}
                  onChange={(repo) => update({ ...source, repo })}
                />
              )}
              {source.kind === "inline_note" ? (
                <>
                  <TextField
                    label="Note name"
                    size="small"
                    value={source.name}
                    onChange={(name) => update({ ...source, name })}
                  />
                  <TextField
                    label="Content"
                    size="small"
                    value={source.content}
                    onChange={(content) => update({ ...source, content })}
                    rows={3}
                  />
                </>
              ) : (
                <TextField
                  label="Path"
                  size="small"
                  value={source.path}
                  onChange={(path) => update({ ...source, path })}
                />
              )}
            </>
          )}
          <Choice<ResourceResolutionMode>
            label="Resolution"
            tip="Controls whether this source tracks live edits or freezes a copy when the step begins."
            value={source.resolution_mode ?? "live_with_hash_check"}
            options={[
              ["live_with_hash_check", "Live with hash check", "Tracks the file hash so Drift policy detects changes mid-step."],
              ["captured_copy", "Captured copy", "Snapshots file contents at step start; unaffected by later edits."],
            ]}
            onChange={(resolution_mode) => update({ ...source, resolution_mode })}
          />
        </>
      )}
    </Rows>
  );
}
