import type { NodeDef } from "../../types";

export interface RewindPrompt {
  label: string;
  text: string;
}

function fenced(markdown: string) {
  return ["```markdown", markdown.trim() || "(empty)", "```"];
}

/** Asks the step that holds the work whether an edit to an earlier document needs a rewind. */
export function parityPrompt({ node, holder, path, previous, proposed }: {
  node: NodeDef;
  holder: NodeDef;
  path: string;
  previous: string;
  proposed: string;
}): RewindPrompt {
  return {
    label: `Check parity in ${holder.name} for proposed edit to ${path}`,
    text: [
      `A human proposed an edit to the completed artifact \`${path}\` on **${node.name}** (\`${node.id}\`), which has already passed to **${holder.name}**.`,
      "",
      `Please check **parity** against the current work in **${holder.name}** and tell us:`,
      `1. Does this edit require a **rewind** back to \`${node.id}\` (call \`icm_request_revision\` or ask to confirm), or`,
      "2. Is it a minor / non-breaking change that keeps parity without rewinding?",
      "",
      `### Previous (\`${path}\`, locked)`,
      ...fenced(previous),
      "",
      "### Proposed edit",
      ...fenced(proposed),
    ].join("\n"),
  };
}
