import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  /** The actions of the page, at the end of the bar. */
  children?: ReactNode;
}

/** The bar on top of a page. Its title takes focus after moving between pages. */
export function PageHeader({ title, children }: PageHeaderProps) {
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2">
      <h1 id="engineer-page-title" tabIndex={-1} className="me-auto text-title text-ink outline-none">{title}</h1>
      {children}
    </header>
  );
}
