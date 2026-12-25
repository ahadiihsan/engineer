import { Label, Meter as AriaMeter } from "react-aria-components";
import { cx } from "./cx";

interface MeterProps {
  /** Whose value it is, for screen readers when the page only shows it above. */
  owner?: string;
  label: string;
  /** From 0 to 100. */
  value: number;
  valueText: string;
  /** Nearly used up. */
  isLow?: boolean;
}

export function Meter({ owner, label, value, valueText, isLow = false }: MeterProps) {
  return (
    <AriaMeter value={value} valueLabel={valueText} className="flex flex-col gap-1.5">
      {({ percentage }) => (
        <>
          <span className="flex justify-between gap-3 text-caption">
            <Label className="text-ink-soft">
              {owner && <span className="sr-only">{owner}</span>} {label}
            </Label>
            <span className={cx("tabular-nums", isLow && "text-fail")}>{valueText}</span>
          </span>
          <span className="block h-1.5 overflow-hidden rounded-full bg-ink/10">
            <span
              className={cx("block h-full rounded-full transition-[width] duration-500 ease-swift forced-color-adjust-none", isLow ? "bg-fail" : "bg-ink")}
              style={{ width: `${percentage}%` }}
            />
          </span>
        </>
      )}
    </AriaMeter>
  );
}
