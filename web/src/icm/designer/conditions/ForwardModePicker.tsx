import { RiCheckLine, RiGitBranchLine, RiInformationLine, RiPlayCircleLine } from "@remixicon/react";
import { cx } from "@/ds/cx";
import type { ForwardMode } from "./conditionDraft";

/** When a forward connection is followed. */
export function ForwardModePicker({ value, isDecisionSource, supportsDefault, onChange }: {
  value: ForwardMode;
  isDecisionSource: boolean;
  supportsDefault: boolean;
  onChange: (mode: ForwardMode) => void;
}) {
  const modeCards: Array<{ value: ForwardMode; label: string; description: string; icon: typeof RiPlayCircleLine }> = [
    {
      value: "always",
      label: "Always",
      description: isDecisionSource ? "Always matches if checked first." : "Run this transition unconditionally.",
      icon: RiPlayCircleLine,
    },
    {
      value: "condition",
      label: "Condition",
      description: "Follow only when the rule below is true.",
      icon: RiGitBranchLine,
    },
    ...(supportsDefault
      ? [{
          value: "default" as const,
          label: "Fallback (else)",
          description: "Used only if no other outgoing branch matches.",
          icon: RiInformationLine,
        }]
      : []),
  ];

  return (
    <div
      className={cx("grid grid-cols-1 gap-2", modeCards.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}
      role="radiogroup"
      aria-label="When to run this connection"
    >
      {modeCards.map((option) => {
        const selected = value === option.value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={cx(
              "flex cursor-pointer flex-col gap-1 rounded-card border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
              selected
                ? "border-ink bg-ground/70"
                : "border-line bg-surface hover:border-ink/35 hover:bg-ground/40",
            )}
          >
            <span className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1.5 text-compact font-semibold text-ink">
                <Icon aria-hidden className={cx("size-3.5 shrink-0", selected ? "text-ink" : "text-ink-soft")} />
                {option.label}
              </span>
              {selected && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />}
            </span>
            <span className="text-micro font-normal leading-snug text-ink-soft">
              {option.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}
