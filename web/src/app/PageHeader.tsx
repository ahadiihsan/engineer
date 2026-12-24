import { RiArrowLeftLine } from "@remixicon/react";
import type { ReactNode } from "react";
import { IconButton } from "@/ds/Button";

interface PageHeaderProps {
  title: string;
  /** Goes up one level, for a page inside another. */
  back?: { label: string; onPress: () => void };
  /** The actions of the page, at the end of the bar. */
  children?: ReactNode;
}

/** The bar on top of a page. Its title takes focus after moving between pages. */
export function PageHeader({ title, back, children }: PageHeaderProps) {
  return (
    <header className="flex min-h-15 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
      {back && <IconButton icon={RiArrowLeftLine} label={back.label} onPress={back.onPress} className="-ms-2" />}
      <h1 id="engineer-page-title" tabIndex={-1} className="me-auto min-w-0 truncate text-title text-ink outline-none">{title}</h1>
      {children}
    </header>
  );
}
