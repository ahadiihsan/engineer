import { useContext, useState } from "react";
import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { RunnersContext } from "../utils/runners";
import { AgentIcon, agentLabel } from "./AgentIcon";
import { cx } from "@/ds/cx";
import { Popover } from "@/ds/Popover";
import { focusRing, stateMotion } from "@/ds/styles";

export const DEFAULT_CHAT_RUNNERS = ["claude", "codex", "agy", "opencode", "commandcode"] as const;

export interface AgentSelectorProps {
  currentRunner: string;
  /** The agents to choose from. Without it, the ones that are turned on. */
  availableRunners?: readonly string[];
  onChangeRunner: (runner: string) => void;
  disabled?: boolean;
}

export function AgentSelector({
  currentRunner,
  availableRunners,
  onChangeRunner,
  disabled = false,
}: AgentSelectorProps) {
  const [open, setOpen] = useState(false);
  const enabled = useContext(RunnersContext);
  const offered = availableRunners ?? enabled;
  // The agent in use may have been turned off since.
  const runners = offered.includes(currentRunner) ? offered : [currentRunner, ...offered];

  const trigger = (
    <AriaButton
      isDisabled={disabled}
      aria-label={`Agent: ${agentLabel(currentRunner)}`}
      className={cx(
        "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-caption text-ink-soft",
        "data-hovered:bg-ground data-hovered:text-ink data-disabled:cursor-not-allowed data-disabled:opacity-50",
        stateMotion,
        focusRing,
      )}
    >
      <AgentIcon runner={currentRunner} size={14} />
      <span className="max-w-24 truncate">{agentLabel(currentRunner)}</span>
      <RiArrowDownSLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
    </AriaButton>
  );

  return (
    <Popover trigger={trigger} label="Switch agent" placement="top end" isOpen={open} onOpenChange={setOpen} className="w-48 p-1.5">
      <div className="px-2 py-1 text-micro font-semibold text-ink-soft">Switch agent</div>
      <div className="flex flex-col gap-0.5">
        {runners.map((runner) => {
          const active = runner === currentRunner;
          return (
            <button
              key={runner}
              type="button"
              onClick={() => {
                setOpen(false);
                if (!active) onChangeRunner(runner);
              }}
              className={cx(
                "flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start text-caption transition-colors outline-none focus-visible:bg-ink/6",
                active ? "bg-ink/6 text-ink" : "text-ink-soft hover:bg-ink/6 hover:text-ink",
              )}
            >
              <AgentIcon runner={runner} size={15} />
              <span className="flex-1 truncate">{agentLabel(runner)}</span>
              {active && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
