import { useContext } from "react";
import { Button } from "@/ds/Button";
import { Dialog } from "@/ds/Dialog";
import { AgentIcon, agentLabel } from "../components/AgentIcon";
import { RunnersContext } from "../utils/runners";
import type { ChatPurpose } from "./chatRequest";

interface AgentPickDialogProps {
  purpose: ChatPurpose;
  workspace: string;
  defaultRunner: string;
  onClose: () => void;
  onPick: (runner: string) => void;
}

/** The last step before a new chat. Picking the agent starts it. */
export function AgentPickDialog({ purpose, workspace, defaultRunner, onClose, onPick }: AgentPickDialogProps) {
  const runners = useContext(RunnersContext);
  return (
    <Dialog
      isOpen
      size="small"
      onClose={onClose}
      title={`Choose an agent for ${purpose === "intake" ? "PRD intake" : "new chat"}`}
      description={`Starting in ${workspace}. You can switch agents anytime mid-session.`}
    >
      {runners.length === 0 && (
        <p className="text-body text-ink-soft">No agent is ready to use. Install one or turn it on in the settings.</p>
      )}
      <div role="group" aria-label="Agent" className="grid grid-cols-2 gap-2">
        {runners.map((runner) => (
          <Button key={runner} autoFocus={runner === defaultRunner} className="justify-start" onPress={() => onPick(runner)}>
            <AgentIcon runner={runner} size={16} />
            {agentLabel(runner)}
          </Button>
        ))}
      </div>
    </Dialog>
  );
}
