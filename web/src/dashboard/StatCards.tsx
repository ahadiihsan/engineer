import { RiInformationLine } from "@remixicon/react";
import { IconButton, type IconComponent } from "@/ds/Button";
import { Tag, type TagTone } from "@/ds/Tag";

const STAGGER_MS = 60;

export interface Stat {
  label: string;
  /** Already formatted, such as "42%". */
  value: string;
  icon?: IconComponent;
  /** A short reading beside the number, such as "3/8". */
  delta?: string;
  /** `strong` when the reading needs the reader. */
  deltaTone?: TagTone;
  /** One line under the number that breaks it down. */
  note?: string;
  /** What is counted, shown when pointing at the information mark. */
  hint?: string;
}

function StatCard({ stat, index }: { stat: Stat; index: number }) {
  const { label, value, icon: Glyph, delta, deltaTone, note, hint } = stat;
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4 shadow-rest motion-safe:animate-rise-in"
      style={{ animationDelay: `${index * STAGGER_MS}ms` }}
    >
      <div className="flex items-center gap-2.5">
        {Glyph && (
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-control border border-line bg-ground text-ink-soft">
            <Glyph aria-hidden className="size-4" />
          </span>
        )}
        <h2 className="min-w-0 flex-1 truncate text-caption text-ink-soft">{label}</h2>
        {hint && <IconButton icon={RiInformationLine} label={hint} size="tiny" className="-me-1" />}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className="text-display tabular-nums text-ink">{value}</p>
        {delta && <Tag tone={deltaTone}>{delta}</Tag>}
      </div>
      {note && <p className="truncate text-caption font-normal text-ink-soft" title={note}>{note}</p>}
    </section>
  );
}

/** The few numbers that sum up a page, side by side. They rise in one after the other. */
export function StatCards({ stats }: { stats: readonly Stat[] }) {
  return (
    <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {stats.map((stat, index) => (
        <StatCard key={stat.label} stat={stat} index={index} />
      ))}
    </div>
  );
}
