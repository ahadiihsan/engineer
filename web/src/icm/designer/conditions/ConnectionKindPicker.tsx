import { RiArrowLeftUpLine, RiArrowRightLine, RiCheckLine } from "@remixicon/react";
import { cx } from "@/ds/cx";
import type { EdgeDef } from "../../types";

const kindOptions = [
  {
    value: "forward" as const,
    label: "Forward",
    description: "Move ahead to the next step in the flow.",
    icon: RiArrowRightLine,
  },
  {
    value: "revision" as const,
    label: "Revision",
    description: "Rewind to an earlier step when rework is requested.",
    icon: RiArrowLeftUpLine,
  },
];

export function ConnectionKindPicker({ value, onChange }: { value: EdgeDef["kind"]; onChange: (kind: EdgeDef["kind"]) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-compact text-ink">Connection type</span>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Connection type">
        {kindOptions.map((option) => {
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
                "flex cursor-pointer items-start gap-2.5 rounded-card border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
                selected
                  ? "border-ink bg-ground/70"
                  : "border-line bg-surface hover:border-ink/35 hover:bg-ground/40",
              )}
            >
              <span
                aria-hidden
                className={cx(
                  "mt-0.5 grid size-6 shrink-0 place-items-center rounded-md",
                  selected
                    ? "bg-ink text-surface"
                    : "bg-ground text-ink-soft",
                )}
              >
                <Icon className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-compact font-semibold text-ink">
                  {option.label}
                  {selected && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />}
                </span>
                <span className="mt-0.5 block text-caption font-normal text-ink-soft">
                  {option.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
