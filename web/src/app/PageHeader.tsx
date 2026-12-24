import type { ReactNode } from "react";

export const PAGE_TITLE_ID = "engineer-page-title";

interface PageHeaderProps {
  title: string;
  /** The actions of the page, at the end of the bar. */
  children?: ReactNode;
}

/** The bar on top of a page. Its title takes focus after moving between pages. */
export function PageHeader({ title, children }: PageHeaderProps) {
  return (
    <header className="flex min-h-15 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2 sm:px-5">
      <h1 id={PAGE_TITLE_ID} tabIndex={-1} className="me-auto min-w-0 truncate text-title text-ink outline-none">{title}</h1>
      {children}
    </header>
  );
}
