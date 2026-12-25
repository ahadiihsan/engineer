import { RiCloseLine } from "@remixicon/react";
import { useId, type ReactNode } from "react";
import { IconButton, type IconComponent } from "@/ds/Button";

/** One subject of the settings. */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="text-heading text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** A setting with its control beside it. */
export function SettingsCard({ title, details, children }: { title: string; details: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-surface shadow-rest p-3">
      <div className="flex min-w-48 flex-1 flex-col gap-0.5">
        <span className="text-label text-ink">{title}</span>
        {details}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** Things that can be added and removed. The last line adds one. */
export function SettingsList({ children, add }: { children: ReactNode; add: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface shadow-rest">
      <ul className="divide-y divide-line not-empty:border-b not-empty:border-line">{children}</ul>
      {add}
    </div>
  );
}

/** Goes on the button that adds to a list, so it fills the last line. */
export const ADD_LINE = "h-11 w-full justify-start rounded-none bg-ground px-3 text-ink data-focus-visible:ring-inset data-focus-visible:ring-offset-0";

interface SettingsRowProps {
  icon: IconComponent;
  title: string;
  details: string;
  /** Shown before the remove button. */
  children?: ReactNode;
  onRemove: () => void;
  isDisabled: boolean;
}

/** One thing in a list that can be taken out again. */
export function SettingsRow({ icon: Glyph, title, details, children, onRemove, isDisabled }: SettingsRowProps) {
  return (
    <li className="flex min-h-14 items-center gap-3 px-3 py-2">
      <Glyph aria-hidden className="size-5 shrink-0 text-ink-soft" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label text-ink">{title}</span>
        <span title={details} className="truncate text-caption font-normal text-ink-soft">{details}</span>
      </div>
      {children}
      <IconButton size="small" icon={RiCloseLine} label={`Remove ${title}`} isDisabled={isDisabled} onPress={onRemove} />
    </li>
  );
}
