import { RiCloseLine } from "@remixicon/react";
import { useId, type ReactNode } from "react";
import { IconButton, type IconComponent } from "@/ds/Button";

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: ReactNode;
}

/** One subject of the settings. */
export function SettingsSection({ title, description, children }: SettingsSectionProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={titleId} className="text-heading text-ink">{title}</h2>
        {description && <p className="text-body text-ink-soft">{description}</p>}
      </div>
      {children}
    </section>
  );
}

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
    <li className="flex items-center gap-3 py-2 ps-4 pe-2">
      <Glyph aria-hidden className="size-5 shrink-0 text-ink-soft" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label text-ink">{title}</span>
        <span title={details} className="truncate text-caption font-normal text-ink-soft">{details}</span>
      </div>
      {children}
      <IconButton icon={RiCloseLine} label={`Remove ${title}`} isDisabled={isDisabled} onPress={onRemove} />
    </li>
  );
}
