import { Label, Meter as AriaMeter } from "react-aria-components";
import { cx } from "@/ds/cx";

export const DASH_COUNT = 24;
const FULL_PERCENT = 100;

const FILLS = {
  /** The part the reader should look at. */
  ink: "bg-ink",
  /** A part that is only there for the comparison. */
  quiet: "bg-ink/35",
  fail: "bg-fail",
} as const;

export type MeterTone = keyof typeof FILLS;

interface MeterProps {
  label: string;
  /** The label is only read aloud, for a bar that sits under its own heading. */
  isLabelHidden?: boolean;
  value: number;
  maxValue?: number;
  /** The level in words, such as "3 / 8". Shown at the end of the label row. */
  valueText?: string;
  /** One bar, or a row of short segments for a count of things. */
  variant?: "bar" | "dashes";
  tone?: MeterTone;
}

/** Any level above zero lights at least one segment; only a full meter lights the last. */
export function litDashes(percentage: number): number {
  if (percentage <= 0) return 0;
  if (percentage >= FULL_PERCENT) return DASH_COUNT;
  return Math.min(DASH_COUNT - 1, Math.max(1, Math.round((percentage / FULL_PERCENT) * DASH_COUNT)));
}

/** A level within a known range on the dashboard. */
export function Meter({
  label,
  isLabelHidden = false,
  value,
  maxValue = FULL_PERCENT,
  valueText,
  variant = "bar",
  tone = "ink",
}: MeterProps) {
  return (
    <AriaMeter
      aria-label={isLabelHidden ? label : undefined}
      value={value}
      maxValue={maxValue}
      valueLabel={valueText}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {({ percentage }) => (
        <>
          {!isLabelHidden && (
            <span className="flex justify-between gap-3 text-caption">
              <Label className="truncate text-ink-soft">{label}</Label>
              {valueText && <span className="shrink-0 tabular-nums text-ink">{valueText}</span>}
            </span>
          )}
          {variant === "dashes" ? (
            <span aria-hidden className="flex h-3 justify-between forced-color-adjust-none">
              {Array.from({ length: DASH_COUNT }, (_, index) => (
                <span
                  key={index}
                  className={cx(
                    "h-full w-1 rounded-full transition-[background-color] duration-300 ease-out",
                    index < litDashes(percentage) ? FILLS[tone] : "bg-ink/8",
                  )}
                />
              ))}
            </span>
          ) : (
            <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-ink/8">
              <span
                className={cx("block h-full rounded-full transition-[width] duration-500 ease-swift forced-color-adjust-none", FILLS[tone])}
                style={{ width: `${percentage}%` }}
              />
            </span>
          )}
        </>
      )}
    </AriaMeter>
  );
}
