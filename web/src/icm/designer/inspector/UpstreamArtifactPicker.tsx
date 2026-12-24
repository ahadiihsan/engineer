import { Choice } from "../../fields";
import type { NodeDef } from "../../types";

export function UpstreamArtifactPicker({
  upstreamNodes,
  allNodes,
  nodeId,
  path,
  onChange,
  pathLabel = "Artifact path",
  emptyMessage,
}: {
  upstreamNodes: NodeDef[];
  allNodes: NodeDef[];
  nodeId: string;
  path: string;
  onChange: (next: { node_id: string; path: string }) => void;
  pathLabel?: string;
  emptyMessage?: string;
}) {
  const upstreamWithOutputs = upstreamNodes.filter((n) => n.outputs.some((o) => o.path.trim()));
  const nodeOptions: Array<readonly [string, string, string]> = upstreamWithOutputs.map((n) => {
    const paths = n.outputs.map((o) => o.path.trim()).filter(Boolean);
    const preview = paths.length === 1
      ? `1 output: ${paths[0]}`
      : `${paths.length} outputs: ${paths.slice(0, 2).join(", ")}${paths.length > 2 ? "…" : ""}`;
    return [n.id, n.name, preview];
  });

  if (nodeId && !upstreamWithOutputs.some((n) => n.id === nodeId)) {
    const existing = allNodes.find((n) => n.id === nodeId);
    const isUpstream = upstreamNodes.some((n) => n.id === nodeId);
    const note = !existing
      ? "Missing node reference."
      : isUpstream
        ? "This previous step does not declare any outputs yet."
        : "Not a previous step connected by a forward edge.";
    nodeOptions.push([nodeId, existing?.name ?? nodeId, note]);
  }

  const selectedProducer = allNodes.find((n) => n.id === nodeId);
  const declaredOutputs = (selectedProducer?.outputs ?? []).filter((o) => o.path.trim());
  const pathOptions: Array<readonly [string, string, string]> = declaredOutputs.map((o) => [
    o.path.trim(),
    o.path.trim(),
    o.description.trim() || (o.required ? "Required output" : "Optional output"),
  ]);

  if (path && !pathOptions.some(([id]) => id === path)) {
    pathOptions.push([path, path, "No longer declared by the selected step."]);
  }

  if (upstreamWithOutputs.length === 0 && !nodeId) {
    return (
      <p className="rounded-card border border-dashed border-line px-3 py-2.5 text-caption font-normal text-ink-soft sm:col-span-2">
        {emptyMessage ?? (upstreamNodes.length === 0
          ? "Connect a previous step with outputs first. External files belong under Context → Mount or Reference."
          : "None of the previous steps declare outputs yet. Add an Output on an earlier step, or load external files under Context → Mount or Reference.")}
      </p>
    );
  }

  return (
    <>
      <Choice
        label="Source node"
        tip="Only previous steps connected by forward edges that declare Outputs are selectable."
        value={nodeId || null}
        placeholder="Select previous step"
        options={nodeOptions}
        onChange={(nextNodeId) => {
          const producer = allNodes.find((n) => n.id === nextNodeId);
          const outputs = (producer?.outputs ?? []).map((o) => o.path.trim()).filter(Boolean);
          const nextPath = outputs.length === 1
            ? outputs[0]
            : outputs.includes(path)
              ? path
              : "";
          onChange({ node_id: nextNodeId, path: nextPath });
        }}
      />
      <Choice
        label={pathLabel}
        tip="Derived strictly from the selected previous step's declared Outputs. For files outside the workflow, use Context → Mount or Reference."
        value={path || null}
        placeholder={nodeId ? (pathOptions.length ? "Select declared output" : "No outputs declared on this step") : "Select a source node first"}
        disabled={!nodeId || pathOptions.length === 0}
        options={pathOptions}
        onChange={(nextPath) => onChange({ node_id: nodeId, path: nextPath })}
      />
    </>
  );
}
