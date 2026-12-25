import { TextField } from "@/ds/TextField";
import { InfoTip, Rows } from "../../fields";
import type { NodeDef } from "../../types";
import { Section } from "./Section";
import { SwitchWithTip } from "./SwitchWithTip";
import { UpstreamInputsField } from "./UpstreamInputsField";

export function ArtifactsSection({ node, nodes, upstreamNodes, onChange }: {
  node: NodeDef;
  nodes: NodeDef[];
  upstreamNodes: NodeDef[];
  onChange: (patch: Partial<NodeDef>) => void;
}) {
  return (
    <Section
      title="Artifacts"
      description="Declares which upstream outputs this step depends on and which files it must produce to finish."
    >
      <UpstreamInputsField
        upstreamNodes={upstreamNodes}
        allNodes={nodes}
        inputs={node.inputs}
        onChange={(inputs) => onChange({ inputs })}
      />
      <Rows
        label="Outputs"
        addLabel="Add output"
        itemLabel={(output, index) => output.path.trim() || `Output #${index + 1}`}
        labelExtra={
          <InfoTip
            label="About Outputs"
            text="Files this step promises to write. Downstream nodes can declare these paths as their Inputs."
          />
        }
        description="Deliverable files produced by this step. Downstream steps select these paths as Inputs."
        items={node.outputs}
        onChange={(outputs) => onChange({ outputs })}
        create={() => ({ path: "", description: "", required: true, non_empty: true })}
      >
        {(output, update) => (
          <>
            <TextField
              label="Output path"
              size="small"
              value={output.path}
              onChange={(path) => update({ ...output, path })}
            />
            <TextField
              label="Description"
              size="small"
              rows={2}
              value={output.description}
              onChange={(description) => update({ ...output, description })}
            />
            <SwitchWithTip
              isSelected={output.required}
              onChange={(required) => update({ ...output, required })}
              label="Required"
              tip="Step cannot complete until this output file exists."
            />
            <SwitchWithTip
              isSelected={output.non_empty}
              onChange={(non_empty) => update({ ...output, non_empty })}
              label="Must be non-empty"
              tip="Rejects empty placeholder files when verifying completion."
            />
          </>
        )}
      </Rows>
    </Section>
  );
}
