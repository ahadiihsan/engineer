import { useState } from "react";
import { RiArrowRightSLine, RiCheckLine, RiFileCopyLine, RiFlowChart, RiFolderAddLine, RiSettings3Line, RiTerminalBoxLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton, type IconComponent } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Logo } from "@/ds/Logo";
import { focusRing, liftCard } from "@/ds/styles";

const INIT_COMMAND = "engineer init my-repo --target . --artifacts ~/.engineer/workspaces/my-repo";
const COPIED_MS = 1800;

const HINTS = {
  dashboard: "Dashboard metrics aggregate across your registered workspaces.",
  board: "Your planning board tracks work items and execution tickets per workspace.",
  workspaces: "Workspace-scoped AI chats and PRD intake sessions start inside a workspace.",
  icm: "ICM runs, workflows, and context policies operate on your registered workspaces.",
} as const;

interface WelcomeProps {
  page: keyof typeof HINTS;
  onAddWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenDesigner?: () => void;
}

interface ChoiceProps {
  icon: IconComponent;
  title: string;
  text: string;
  isMain?: boolean;
  onPress: () => void;
}

function Choice({ icon: Glyph, title, text, isMain, onPress }: ChoiceProps) {
  return (
    <AriaButton
      onPress={onPress}
      className={cx("group flex w-full cursor-pointer items-center gap-3 rounded-panel px-4 py-3 text-start", liftCard, focusRing)}
    >
      <span
        className={cx(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-control transition-[background-color,color,border-color] duration-200",
          isMain
            ? "bg-ink bg-(image:--sheen-ink) text-surface shadow-ink"
            : "border border-line bg-ground text-ink-soft group-data-hovered:border-ink/25 group-data-hovered:text-ink",
        )}
      >
        <Glyph aria-hidden className="size-4.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-label text-ink">{title}</span>
        <span className="text-caption font-normal text-pretty text-ink-soft">{text}</span>
      </span>
      <RiArrowRightSLine
        aria-hidden
        className="size-4.5 shrink-0 text-ink-soft transition-[translate,color] duration-200 ease-swift group-data-hovered:translate-x-0.5 group-data-hovered:text-ink rtl:rotate-180"
      />
    </AriaButton>
  );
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
    <div className="relative isolate flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
      <div className="flex w-full max-w-xl flex-col items-center text-center motion-safe:animate-rise-in">
        <Logo className="text-[2.5rem]" />
        <h2 className="mt-5 text-display text-balance text-ink">Welcome to ecplane</h2>
        <p className="mt-2 max-w-md text-body text-pretty text-ink-soft">{HINTS[page]} Register a repository workspace to get started.</p>
        <div className="mt-7 flex w-full max-w-md flex-col gap-2 text-start">
          <span className="px-1 text-caption text-ink-soft">Start</span>
          <Choice isMain icon={RiFolderAddLine} title="Add workspace…" text="Create a standalone workspace or connect a local project folder" onPress={onAddWorkspace} />
          {onOpenDesigner && (
            <Choice
              icon={RiFlowChart}
              title="Open Workflow Designer"
              text="Design global workflows and reusable context policies before adding a workspace"
              onPress={onOpenDesigner}
            />
          )}
          <Choice icon={RiSettings3Line} title="Configure ecplane settings" text="Enable AI agents, GitHub listener, SQL MCP, or Google Cloud" onPress={onOpenSettings} />
        </div>
        <div className="mt-5 flex w-full max-w-md flex-col gap-1.5 text-start">
          <span className="inline-flex items-center gap-1.5 px-1 text-caption text-ink-soft">
            <RiTerminalBoxLine aria-hidden className="size-3.5" />
            Or initialize from terminal
          </span>
          <div className="flex items-center gap-2 rounded-card border border-line bg-surface py-1 ps-3 pe-1 shadow-rest">
            <code tabIndex={0} className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-caption font-normal text-ink-soft">{INIT_COMMAND}</code>
            <IconButton size="small" icon={isCopied ? RiCheckLine : RiFileCopyLine} label={isCopied ? "Copied" : "Copy command"} onPress={() => void copy()} />
          </div>
        </div>
      </div>
    </div>
  );
}
