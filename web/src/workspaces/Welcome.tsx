import { useState } from "react";
import { RiCheckLine, RiFileCopyLine, RiFlowChart, RiFolderAddLine, RiSettings3Line } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Logo } from "@/ds/Logo";

const INIT_COMMAND = "engineer init my-repo --target . --artifacts ~/.engineer/workspaces/my-repo";
const COPIED_MS = 1800;

const HINTS = {
  dashboard: "The dashboard shows what happens in all your workspaces.",
  board: "The board shows the work items and tickets of a workspace.",
  chat: "Chats with an agent belong to a workspace.",
  icm: "Workflows run on the project of a workspace.",
} as const;

interface WelcomeProps {
  page: keyof typeof HINTS;
  onAddWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenDesigner?: () => void;
}

/** The first thing to see: every page needs a workspace. */
export function Welcome({ page, onAddWorkspace, onOpenSettings, onOpenDesigner }: WelcomeProps) {
  const [isCopied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(INIT_COMMAND);
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      // Without permission to copy, the command can still be selected.
    }
  };

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <div className="flex w-full max-w-md flex-col items-center gap-6 text-center">
        <Logo className="text-[2.5rem]" />
        <div className="flex flex-col gap-1">
          <h2 className="text-title text-ink">Start with a workspace</h2>
          <p className="text-body text-ink-soft">{HINTS[page]} Connect a project folder, or start without one.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" icon={RiFolderAddLine} onPress={onAddWorkspace}>Add workspace</Button>
          {onOpenDesigner && <Button icon={RiFlowChart} onPress={onOpenDesigner}>Open workflow designer</Button>}
          <Button icon={RiSettings3Line} onPress={onOpenSettings}>Settings</Button>
        </div>
        <div className="flex w-full flex-col gap-1.5 text-start">
          <span className="text-caption text-ink-soft">Or from a terminal</span>
          <div className="flex items-center gap-2 rounded-control border border-line bg-ground py-1 ps-3 pe-1">
            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-caption font-normal text-ink">{INIT_COMMAND}</code>
            <IconButton size="small" icon={isCopied ? RiCheckLine : RiFileCopyLine} label={isCopied ? "Copied" : "Copy command"} onPress={() => void copy()} />
          </div>
        </div>
      </div>
    </div>
  );
}
