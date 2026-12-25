import {
  RiAddLine,
  RiCloseLine,
  RiFileTextLine,
  RiGitCommitLine,
  RiLayoutRightLine,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import { DiffReviewPane } from "./DiffReviewPane";
import { FilePreviewPane } from "./FilePreviewPane";
import type { PullRequestsState } from "../utils/usePullRequests";
import { PullRequestIcon } from "./PullRequestLinks";
import { PullRequestPane } from "./PullRequestPane";
import { TerminalPane } from "./TerminalPane";

export type RightPanelTabKind = "terminal" | "file" | "diff" | "pull_request";

export interface RightPanelTab {
  id: string;
  kind: RightPanelTabKind;
  title: string;
  workspace: string;
  cwd?: string;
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
  pullRequests?: PullRequestsState;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTerminal?: () => void;
  onCollapse: () => void;
  onOpenInDirectory?: (target: { targetId: string; path: string; line?: number }) => void;
}

export function WorkspaceRightPanel({
  tabs,
  activeTabId,
  theme = "dark",
  pullRequests,
  onSelectTab,
  onCloseTab,
  onNewTerminal,
  onCollapse,
  onOpenInDirectory,
}: WorkspaceRightPanelProps) {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-s border-separator-border bg-background-primary-default">
      {/* Tab bar */}
      <div className="flex h-[45px] shrink-0 items-center justify-between gap-1 border-b border-separator-border bg-background-secondary-default px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={cx(
                  "group/tab flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-caption-1-medium transition-colors duration-150",
                  isActive
                    ? "bg-background-primary-default text-text-primary shadow-2xs"
                    : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                )}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.kind === "file" ? (
                  <RiFileTextLine
                    aria-hidden
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-foreground-icon-primary"
                        : "text-foreground-icon-tertiary",
                    )}
                  />
                ) : tab.kind === "diff" ? (
                  <RiGitCommitLine
                    aria-hidden
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-foreground-icon-primary"
                        : "text-foreground-icon-tertiary",
                    )}
                  />
                ) : tab.kind === "pull_request" ? (
                  <PullRequestIcon
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-foreground-icon-primary"
                        : "text-foreground-icon-tertiary",
                    )}
                  />
                ) : (
                  <RiTerminalBoxLine
                    aria-hidden
                    className={cx(
                      "size-3.5 shrink-0",
                      isActive
                        ? "text-foreground-icon-primary"
                        : "text-foreground-icon-tertiary",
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
                    "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    isActive ? "opacity-80 hover:opacity-100" : "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
                  )}
                >
                  <RiCloseLine aria-hidden className="size-3" />
                </button>
              </div>
            );
          })}
          {onNewTerminal && (
            <button
              type="button"
              aria-label="New terminal tab"
              title="New terminal"
              onClick={onNewTerminal}
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <RiAddLine aria-hidden className="size-4" />
            </button>
          )}
        </div>

        <button
          type="button"
          aria-label="Hide side panel"
          title="Hide side panel"
          onClick={onCollapse}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <RiLayoutRightLine aria-hidden className="size-4" />
        </button>
      </div>

      {/* Tab content */}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {tabs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <RiTerminalBoxLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
            <p className="text-body-2-regular text-text-secondary">
              No panes open.
            </p>
            {onNewTerminal && (
              <button
                type="button"
                onClick={onNewTerminal}
                className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border-button-default bg-background-secondary-default px-3 py-1.5 text-caption-1-medium text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              >
                <RiAddLine aria-hidden className="size-3.5" />
                New terminal
              </button>
            )}
          </div>
        ) : (
          tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            if (tab.kind === "terminal") {
              return (
                <div
                  key={tab.id}
                  className={cx(
                    "h-full min-h-0 w-full flex-1",
                    isActive ? "flex" : "hidden",
                  )}
                >
                  <TerminalPane
                    workspace={tab.workspace}
                    terminalId={tab.id}
                    title={tab.title}
                    cwd={tab.cwd}
                    active={isActive}
                    theme={theme}
                  />
                </div>
              );
            }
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
            if (tab.kind === "pull_request" && pullRequests) {
              return (
                <div
                  key={tab.id}
                  className={cx(
                    "h-full min-h-0 w-full flex-1",
                    isActive ? "flex" : "hidden",
                  )}
                >
                  <PullRequestPane
                    workspace={tab.workspace}
                    pullRequests={pullRequests}
                    active={isActive}
                    theme={theme}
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
