import { RiArrowGoBackLine, RiSaveLine, RiUploadCloudLine } from "@remixicon/react";
import type { ContextPolicyDef } from "../types";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { FeedbackBanner } from "./FeedbackBanner";
import type { PolicyLibrary } from "./usePolicyLibrary";

/** Which draft is open and whether it is saved, with the actions to save and publish it. */
export function PolicyEditorBar({ library, draft }: { library: PolicyLibrary; draft: ContextPolicyDef }) {
  const { selectedSummary, savingDraft, publishing, busyPolicy, handleSaveDraft, handlePublish, editor } = library;
  const { isPolicyDirty, handleRevertDraft, policyFeedback, setPolicyFeedback } = editor;

  return (
    <div className="shrink-0 border-b border-line bg-surface px-6 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="truncate text-title text-ink">
            {draft.name || draft.id}
          </h2>
          <span
            dir="ltr"
            className="rounded-md bg-ground px-2 py-0.5 font-mono text-caption text-ink-soft"
          >
            {draft.scope}:{draft.id}
          </span>
          <Tag tone="strong" className="rounded-md px-1.5 py-0.5">
            draft
          </Tag>
          {selectedSummary?.latest_version !== null &&
            selectedSummary?.latest_version !== undefined && (
              <Tag
                className="rounded-md px-1.5 py-0.5 font-mono"
              >
                latest v{selectedSummary.latest_version}
              </Tag>
            )}
          {isPolicyDirty && (
            <Tag
              tone="strong"
              className="rounded-md px-1.5 py-0.5"
            >
              Unsaved changes
            </Tag>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isPolicyDirty && (
            <Button
              variant="quiet"
              size="small"
              icon={RiArrowGoBackLine}
              isDisabled={busyPolicy}
              onPress={handleRevertDraft}
            >
              Revert
            </Button>
          )}
          <Button
            variant="secondary"
            size="small"
            icon={RiSaveLine}
            isDisabled={busyPolicy || !isPolicyDirty}
            onPress={() => void handleSaveDraft()}
          >
            {savingDraft ? "Saving…" : "Save Draft"}
          </Button>
          <Button
            variant="primary"
            size="small"
            icon={RiUploadCloudLine}
            isDisabled={busyPolicy}
            onPress={() => void handlePublish()}
          >
            {publishing ? "Publishing…" : "Publish New Version"}
          </Button>
        </div>
      </div>

      {policyFeedback && (
        <div className="mt-3">
          <FeedbackBanner
            feedback={policyFeedback}
            onDismiss={() => setPolicyFeedback(null)}
          />
        </div>
      )}
    </div>
  );
}
