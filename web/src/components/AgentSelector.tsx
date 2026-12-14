import { useState } from "react";
import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import { Popover, PopoverTrigger } from "@/components/base/popover/popover";
import { cx } from "@/utils/cx";
import { AgentIcon, agentLabel } from "./AgentIcon";

export const DEFAULT_CHAT_RUNNERS = ["claude", "codex", "agy", "opencode", "commandcode"] as const;

export interface AgentSelectorProps {
  currentRunner: string;
  availableRunners?: readonly string[];
  onChangeRunner: (runner: string) => void;
  disabled?: boolean;
}

export function AgentSelector({
  currentRunner,
  availableRunners = DEFAULT_CHAT_RUNNERS,
  onChangeRunner,
  disabled = false,
}: AgentSelectorProps) {
  const [open, setOpen] = useState(false);

  return (
    <PopoverTrigger isOpen={open} onOpenChange={setOpen}>
      <button
        type="button"
        disabled={disabled}
        aria-label={`Agent: ${agentLabel(currentRunner)}`}
        className={cx(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-separator-border bg-background-primary-default px-2.5 text-caption-1-medium text-text-secondary transition-colors outline-none",
          "hover:bg-background-secondary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring",
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        )}
      >
        <AgentIcon runner={currentRunner} size={14} />
        <span className="max-w-24 truncate">{agentLabel(currentRunner)}</span>
        <RiArrowDownSLine
          aria-hidden
          className="size-3.5 shrink-0 text-foreground-icon-tertiary"
        />
      </button>
      <Popover placement="top end" offset={8} className="w-48 p-1.5">
        <div className="px-2 py-1 text-caption-2-semibold text-text-tertiary">
          Switch agent
        </div>
        <div className="flex flex-col gap-0.5">
          {availableRunners.map((runner) => {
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
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-caption-1-medium transition-colors cursor-pointer outline-none",
                  active
                    ? "bg-background-secondary-default text-text-primary"
                    : "text-text-secondary hover:bg-background-secondary-default hover:text-text-primary",
                )}
              >
                <AgentIcon runner={runner} size={15} />
                <span className="flex-1 truncate">{agentLabel(runner)}</span>
                {active && (
                  <RiCheckLine
                    aria-hidden
                    className="size-3.5 shrink-0 text-accent-500"
                  />
                )}
              </button>
            );
          })}
        </div>
      </Popover>
    </PopoverTrigger>
  );
}
