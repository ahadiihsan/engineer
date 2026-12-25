import { RiArrowLeftLine } from "@remixicon/react";
import { RichMarkdown } from "./RichMarkdown";
import type { Stage, WorkItemSummary } from "../types";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { cx } from "@/ds/cx";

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
      <div className="flex w-full shrink-0 flex-col border-b border-line bg-surface lg:w-72 lg:border-b-0 lg:border-e">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <Button variant="quiet" size="small" icon={RiArrowLeftLine} onPress={onBackToBoard}>
            Board
          </Button>
          <span className="text-caption text-ink-soft">
            Waiting for gate · {reviewItems.length}
          </span>
        </div>
        <div className="flex max-h-48 flex-col gap-2 overflow-y-auto p-3 lg:max-h-none lg:flex-1">
          {reviewItems.length === 0 ? (
            <div className="p-6 text-center text-body text-ink-soft">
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
                  "rounded-card border p-3 cursor-pointer transition-colors flex flex-col gap-1.5",
                  actionFocus,
                  isSelected(item)
                    ? "border-ink bg-ink/2"
                    : "border-line bg-ground hover:border-ink/45"
                )}
              >
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="block text-caption font-semibold font-mono text-ink-soft">{item.id}</span>
                  <span className="block text-micro font-mono text-ink-soft">{item.stage}</span>
                </span>
                <span className="block text-label text-ink">{item.title}</span>
                {item.workspace && (
                  <span className="block truncate font-mono text-micro text-ink-soft">
                    {item.workspace}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col bg-surface lg:min-h-0">
        {statusMsg && <p role="status" className="px-4 py-2 text-body text-ink-soft">{statusMsg}</p>}
        {activeReviewItem ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-6">
              <div>
                <h2 className="text-title text-ink wrap-anywhere">
                  {activeReviewItem.id} — {activeReviewItem.title}
                </h2>
                <div className="text-caption text-ink-soft mt-0.5">
                  {activeReviewItem.workspace ? `${activeReviewItem.workspace} · ` : ""}
                  Stage: {stageBadgeLabel(activeReviewItem.stage)} · {reviewFile}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="small" onPress={() => onOpenWorkspace(activeReviewItem)}>
                  Open Workspace
                </Button>
                {activeReviewItem.gate === "rewind_required" ? (
                  <>
                    <Button
                      variant="secondary"
                      size="small"
                      onPress={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "rewind-resolve", { apply: false })}
                    >
                      Override
                    </Button>
                    <Button
                      variant="primary"
                      size="small"
                      onPress={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "rewind-resolve", { apply: true })}
                    >
                      Approve Patch &amp; Rewind
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="primary"
                    size="small"
                    isDisabled={!canApproveReview}
                    onPress={() => onRunItemAction(activeReviewItem.workspace ?? "", activeReviewItem.id, "approve-advance")}
                  >
                    Approve &amp; Advance →
                  </Button>
                )}
              </div>
            </div>
            <div className="flex-1 p-4 sm:p-6 lg:overflow-y-auto">
              {!reviewPreview ? (
                <p role="status" className="text-body text-ink-soft">Loading stage artifact…</p>
              ) : reviewPreview.status === "missing" ? (
                <p className="text-body text-ink-soft">No stage artifact available.</p>
              ) : reviewPreview.status === "error" && reviewPreview.content === null ? (
                <p role="alert" className="text-body text-fail">
                  {reviewPreview.error || "Could not load stage artifact."}
                </p>
              ) : (
                <>
                  {reviewPreview.status === "error" && (
                    <Notice tone="error" className="mb-3">
                      {reviewPreview.error || "Could not refresh stage artifact. Showing last loaded content."}
                    </Notice>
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
