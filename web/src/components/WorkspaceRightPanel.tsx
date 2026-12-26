import {
  RiCloseLine,
  RiFileTextLine,
  RiGitCommitLine,
  RiLayoutRightLine,
} from "@remixicon/react";
import { DiffReviewPane } from "./DiffReviewPane";
import { FilePreviewPane } from "./FilePreviewPane";
import { cx } from "@/ds/cx";

export type RightPanelTabKind = "file" | "diff";

export interface RightPanelTab {
  id: string;
  kind: RightPanelTabKind;
  title: string;
  workspace: string;
  fileRef?: string;
  line?: number;
  endLine?: number;
  resourceId?: string;
  focusFileKey?: string;
}

export interface WorkspaceRightPanelProps {
  tabs: RightPanelTab[];
  activeTabId: string | null;
  theme?: "light" | "dark";
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCollapse: () => void;
  onOpenInDirectory?: (target: { targetId: string; path: string; line?: number }) => void;
}

export function WorkspaceRightPanel({
  tabs,
  activeTabId,
  theme = "dark",
  onSelectTab,
  onCloseTab,
  onCollapse,
  onOpenInDirectory,
}: WorkspaceRightPanelProps) {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-s border-line bg-surface">
      {/* Tab bar */}
      <div className="flex h-[45px] shrink-0 items-center justify-between gap-1 border-b border-line bg-ground px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={cx(
                  "group/tab flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-2.5 py-1.5 text-caption transition-colors duration-150",
                  isActive
                    ? "bg-surface text-ink shadow-rest"
                    : "text-ink-soft hover:bg-ink/6 hover:text-ink",
                )}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.kind === "file" ? (
                  <RiFileTextLine
                    aria-hidden
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-ink"
                        : "text-ink-soft",
                    )}
                  />
                ) : (
                  <RiGitCommitLine
                    aria-hidden
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-ink"
                        : "text-ink-soft",
                    )}
                  />
                )}
                <span className="min-w-0 truncate">{tab.title}</span>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  title={`Close ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className={cx(
                    "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-ink-soft outline-none transition-colors duration-150 hover:bg-ink/6 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink",
                    isActive ? "opacity-80 hover:opacity-100" : "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
                  )}
                >
                  <RiCloseLine aria-hidden className="size-3" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          aria-label="Hide side panel"
          title="Hide side panel"
          onClick={onCollapse}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-control text-ink-soft outline-none transition-colors duration-150 hover:bg-ink/6 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiLayoutRightLine aria-hidden className="size-4" />
        </button>
      </div>

      {/* Tab content */}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {tabs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <RiLayoutRightLine aria-hidden className="size-6 text-ink-soft" />
            <p className="text-compact font-normal text-ink-soft">
              Files and changes you open from the chat show here.
            </p>
          </div>
        ) : (
          tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            if (tab.kind === "file" && (tab.fileRef || tab.resourceId)) {
              return (
                <div
                  key={tab.id}
                  className={cx(
                    "h-full min-h-0 w-full flex-1",
                    isActive ? "flex" : "hidden",
                  )}
                >
                  <FilePreviewPane
                    workspace={tab.workspace}
                    fileRef={tab.fileRef}
                    line={tab.line}
                    endLine={tab.endLine}
                    resourceId={tab.resourceId}
                    active={isActive}
                    theme={theme}
                    onOpenInDirectory={onOpenInDirectory}
                  />
                </div>
              );
            }
            if (tab.kind === "diff") {
              return (
                <div
                  key={tab.id}
                  className={cx(
                    "h-full min-h-0 w-full flex-1",
                    isActive ? "flex" : "hidden",
                  )}
                >
                  <DiffReviewPane
                    workspace={tab.workspace}
                    focusFileKey={tab.focusFileKey}
                    active={isActive}
                  />
                </div>
              );
            }
            return null;
          })
        )}
      </div>
    </div>
  );
}
