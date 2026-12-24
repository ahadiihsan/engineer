import type { ReactNode, Ref } from "react";
import { cx } from "../cx";

const PAGE_ID = "app-page";

interface AppFrameProps {
  /** A `Sidebar` or a `Topbar`. */
  navigation: ReactNode;
  hasSidebar: boolean;
  pageRef?: Ref<HTMLElement>;
  children: ReactNode;
}

/** The whole window: navigation, and one page panel beside or below it. */
export function AppFrame({ navigation, hasSidebar, pageRef, children }: AppFrameProps) {
  return (
    <div
      className={cx(
        "grid h-dvh overflow-hidden bg-ground font-sans text-ink",
        hasSidebar
          ? "grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
          : "grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-y-2 sm:gap-y-3",
      )}
    >
      <a
        href={`#${PAGE_ID}`}
        className="fixed start-3 top-3 z-50 -translate-y-20 rounded-control bg-ink px-3 py-2 text-label text-surface focus:translate-y-0"
      >
        Skip to page
      </a>
      {navigation}
      <main
        ref={pageRef}
        id={PAGE_ID}
        tabIndex={-1}
        className={cx(
          "@container/shell me-2 mb-2 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-shell outline-none sm:me-5 sm:mb-3 sm:rounded-shell",
          hasSidebar ? "ms-0.5 mt-2 sm:mt-3" : "ms-2 sm:ms-5 sm:mt-2",
        )}
      >
        {children}
      </main>
    </div>
  );
}
