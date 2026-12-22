import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { RichMarkdown } from "./RichMarkdown";
import { cx } from "@/utils/cx";
import type { Stage, WorkItemSummary } from "../types";

export type ReviewArtifactState = {
  key: string;
  status: "loaded" | "missing" | "error";
  content: string | null;
  error?: string;
};

export function ReviewBoardView({
  reviewItems,
  activeReviewItem,
  reviewFile,
  reviewPreview,
  canApproveReview,
  statusMsg,
  theme,
  actionFocus,
  stageBadgeLabel,
  onBackToBoard,
  onSelectItem,
  onOpenWorkspace,
  onRunItemAction,
}: {
  reviewItems: WorkItemSummary[];
  activeReviewItem: WorkItemSummary | null;
  reviewFile: string | null;
  reviewPreview: ReviewArtifactState | null;
  canApproveReview: boolean;
  statusMsg: string;
  theme: "light" | "dark";
  actionFocus: string;
  stageBadgeLabel: (stage: Stage) => string;
  onBackToBoard: () => void;
  onSelectItem: (item: WorkItemSummary) => void;
  onOpenWorkspace: (item: WorkItemSummary) => void;
  onRunItemAction: (workspace: string, id: string, action: string, body?: Record<string, unknown>) => void;
}) {
  const isSelected = (item: WorkItemSummary) =>
    activeReviewItem !== null &&
    activeReviewItem.id === item.id &&
    (activeReviewItem.workspace ?? "") === (item.workspace ?? "");

  return (
    <section className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
      <div className="flex w-full shrink-0 flex-col border-b border-separator-border bg-background-primary-default lg:w-72 lg:border-b-0 lg:border-e">
        <div className="flex items-center justify-between gap-2 border-b border-separator-border px-4 py-3">
          <Button variant="ghost" size="small" leadingIcon={RiArrowLeftLine} onClick={onBackToBoard}>
            Board
          </Button>
          <span className="text-caption-1-medium text-text-secondary">
            Waiting for gate · {reviewItems.length}
          </span>
        </div>
        <div className="flex max-h-48 flex-col gap-2 overflow-y-auto p-3 lg:max-h-none lg:flex-1">
          {reviewItems.length === 0 ? (
            <div className="p-6 text-center text-body-regular text-text-tertiary">
              All gates clear. Nothing is awaiting approval right now.
            </div>
          ) : (
            reviewItems.map((item) => (
              <button
                type="button"
                key={`${item.workspace ?? ""}\0${item.id}`}
                onClick={() => onSelectItem(item)}
                aria-pressed={isSelected(item)}
                className={cx(
                  "rounded-xl border p-3 cursor-pointer transition-colors flex flex-col gap-1.5",
                  actionFocus,
                  isSelected(item)
                    ? "border-accent-500 bg-accent-50/40"
                    : "border-separator-border bg-background-secondary-default hover:border-accent-400"
                )}
              >
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="block text-caption-1-semibold font-mono text-text-secondary">{item.id}</span>
                  <span className="block text-caption-2-medium font-mono text-text-tertiary">{item.stage}</span>
                </span>
                <span className="block text-body-medium text-text-primary">{item.title}</span>
                {item.workspace && (
                  <span className="block truncate font-mono text-caption-2-medium text-text-tertiary">
                    {item.workspace}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col bg-background-primary-default lg:min-h-0">
        {statusMsg && <p role="status" className="px-4 py-2 text-body-regular text-text-secondary">{statusMsg}</p>}
        {activeReviewItem ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-separator-border px-4 py-3 sm:px-6">
              <div>
                <h2 className="text-title-3-semibold text-text-primary wrap-anywhere">
                  {activeReviewItem.id} — {activeReviewItem.title}
                </h2>
                <div className="text-caption-1-medium text-text-secondary mt-0.5">
                  {activeReviewItem.workspace ? `${activeReviewItem.workspace} · ` : ""}
                  Stage: {stageBadgeLabel(activeReviewItem.stage)} · {reviewFile}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="small" onClick={() => onOpenWorkspace(activeReviewItem)}>
                  Open Workspace
                </Button>
                {activeReviewItem.gate === "rewind_required" ? (
                  <>
                    <Button
                      variant="secondary"
                      size="small"
                      onClick={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "rewind-resolve", { apply: false })}
                    >
                      Override
                    </Button>
                    <Button
                      variant="primary"
                      size="small"
                      onClick={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "rewind-resolve", { apply: true })}
                    >
                      Approve Patch &amp; Rewind
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="primary"
                    size="small"
                    disabled={!canApproveReview}
                    onClick={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "approve-advance")}
                  >
                    Approve &amp; Advance →
                  </Button>
                )}
              </div>
            </div>
            <div className="flex-1 p-4 sm:p-6 lg:overflow-y-auto">
              {!reviewPreview ? (
                <p role="status" className="text-body-regular text-text-secondary">Loading stage artifact…</p>
              ) : reviewPreview.status === "missing" ? (
                <p className="text-body-regular text-text-secondary">No stage artifact available.</p>
              ) : reviewPreview.status === "error" && reviewPreview.content === null ? (
                <p role="alert" className="text-body-regular text-text-error-primary">
                  {reviewPreview.error || "Could not load stage artifact."}
                </p>
              ) : (
                <>
                  {reviewPreview.status === "error" && (
                    <p role="alert" className="mb-3 rounded-lg border border-notification-error-background bg-notification-error-background/15 px-3 py-2 text-caption-1-medium text-text-error-primary">
                      {reviewPreview.error || "Could not refresh stage artifact. Showing last loaded content."}
                    </p>
                  )}
                  <RichMarkdown
                    content={reviewPreview.content ?? ""}
                    theme={theme}
                    emptyMessage="No stage artifact available."
                  />
                </>
              )}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
