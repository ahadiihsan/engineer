import { useState } from "react";
import { Button } from "@/ds/Button";
import { Dialog } from "@/ds/Dialog";
import { Select } from "@/ds/Select";
import { AgentIcon, agentLabel } from "../components/AgentIcon";
import { DEFAULT_CHAT_RUNNERS } from "../components/AgentSelector";
import type { WorkspaceSummary } from "../types";
import type { ChatPurpose } from "./chatRequest";

interface NewChatDialogProps {
  purpose: ChatPurpose;
  workspaces: WorkspaceSummary[];
  /** The workspace that is picked at first. */
  workspace: string;
  defaultRunner: string;
  onClose: () => void;
  onStart: (workspace: string, runner: string) => void;
}

/** Where the chat happens and with which agent. Picking the agent starts it. */
export function NewChatDialog({ purpose, workspaces, workspace, defaultRunner, onClose, onStart }: NewChatDialogProps) {
  const [picked, setPicked] = useState(workspace);
  return (
    <Dialog
      isOpen
      size="small"
      onClose={onClose}
      title={purpose === "intake" ? "New PRD intake" : "New chat"}
      description="Pick an agent to start. You can switch to another one later."
    >
      <div className="flex flex-col gap-5">
        {workspaces.length > 1 && (
          <Select label="Workspace" options={workspaces.map(({ id }) => ({ id, label: id }))} value={picked} onChange={setPicked} />
        )}
        <div role="group" aria-label="Agent" className="grid grid-cols-2 gap-2">
          {DEFAULT_CHAT_RUNNERS.map((runner) => (
            <Button key={runner} autoFocus={runner === defaultRunner} className="justify-start" onPress={() => onStart(picked, runner)}>
              <AgentIcon runner={runner} size={16} />
              {agentLabel(runner)}
            </Button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
