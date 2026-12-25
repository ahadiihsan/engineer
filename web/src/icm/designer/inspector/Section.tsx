import { createContext, useContext, type ReactNode } from "react";

/** Which section is open. Without it, every section shows. */
export const OpenSectionContext = createContext<string | null>(null);

export function Section({
  sectionId,
  title,
  description,
  children,
}: {
  sectionId?: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const openId = useContext(OpenSectionContext);
  if (openId !== null && openId !== (sectionId ?? title)) return null;

  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3.5 px-5 py-4"
    >
      {description && (
        <p className="text-caption font-normal leading-relaxed text-ink-soft">
          {description}
        </p>
      )}
      {children}
    </section>
  );
}
