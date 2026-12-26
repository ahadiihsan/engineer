import type { ReactNode } from "react";
import { parseProposedBranchSwitch, ProposedBranchSwitchCard } from "../components/ProposedBranchSwitchCard";
import { parseProposedWorkItems, ProposedWorkItemsCard } from "../components/ProposedWorkItemsCard";
import { isTool } from "./toolName";

interface ToolCall {
  call_id: string;
  name: string;
  input: unknown;
}
interface ToolResult {
  is_error?: boolean;
  output: unknown;
}

interface ProposalContext {
  workspace: string;
  branch?: string;
  sessionId: string | null;
  tags: string[];
  onBranchSwitched: () => void;
  onWorkItemsCreated: () => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
}

/** The card for something an agent proposes and the user confirms. Null for every other tool. */
export function proposalCard(call: ToolCall, result: ToolResult | undefined, context: ProposalContext): ReactNode {
  const read = <T,>(parse: (value: unknown) => T | null): T | null =>
    parse(call.input) ?? (result && !result.is_error ? parse(result.output) : null);

  if (isTool(call.name, "propose_branch_switch")) {
    const proposal = read(parseProposedBranchSwitch);
    return proposal && (
      <ProposedBranchSwitchCard
        workspace={context.workspace}
        currentBranch={context.branch}
        proposal={proposal}
        onSwitched={context.onBranchSwitched}
      />
    );
  }
  if (isTool(call.name, "propose_work_items")) {
    const proposal = read(parseProposedWorkItems);
    return proposal && (
      <ProposedWorkItemsCard
        key={call.call_id}
        workspace={context.workspace}
        sessionId={context.sessionId ?? undefined}
        callId={call.call_id}
        sourceSummary={proposal.sourceSummary}
        initialItems={proposal.items}
        existingTags={context.tags}
        onCreated={context.onWorkItemsCreated}
        onSelectWorkItem={context.onOpenWorkItem}
      />
    );
  }
  return null;
}
