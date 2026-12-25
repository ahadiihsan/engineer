import { RiErrorWarningLine, RiRefreshLine, RiShieldCheckLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Spinner } from "@/ds/Spinner";
import { PolicyEditor } from "./PolicyEditor";
import { PolicySidebar } from "./PolicySidebar";
import type { PolicyLibrary } from "./usePolicyLibrary";

/** The list of policies beside the draft of the selected one. On a small screen the draft is below it, and the page scrolls to it. */
export function PoliciesTab({ library }: { library: PolicyLibrary }) {
  const { selectedKey, editor } = library;
  const { draft, draftError, loadingDraft, loadPolicyDraftFor } = editor;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-ground md:flex-row md:overflow-hidden">
      {/* Left Sidebar */}
      <PolicySidebar library={library} />

      {/* Right Policy Draft Editor */}
      <div className="flex h-[80dvh] shrink-0 flex-col overflow-hidden bg-ground md:h-auto md:min-h-0 md:flex-1 md:shrink">
        {!selectedKey ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-2 rounded-panel border border-dashed border-line bg-surface p-8 text-center">
              <RiShieldCheckLine
                className="size-8 text-ink-soft"
                aria-hidden
              />
              <h3 className="text-title text-ink">
                Select a context policy
              </h3>
              <p className="text-compact font-normal text-ink-soft">
                Choose a global or workspace policy from the sidebar to inspect and edit its draft, or click{" "}
                <span className="text-compact text-ink">
                  New Policy
                </span>{" "}
                to create one.
              </p>
            </div>
          </div>
        ) : loadingDraft ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-body text-ink-soft">
            <Spinner size="medium" label="Loading policy draft" />
            <span>Loading draft…</span>
          </div>
        ) : draftError || !draft ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <div
              role="alert"
              className="flex max-w-lg flex-col gap-3 rounded-panel border border-fail bg-fail/8 p-6 text-fail"
            >
              <div className="flex items-center gap-2 text-heading">
                <RiErrorWarningLine className="size-5 shrink-0" aria-hidden />
                <span>Could not load policy draft</span>
              </div>
              <p className="text-compact font-normal">
                {draftError ?? "Policy draft was not returned by the server."}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiRefreshLine}
                  onPress={() => void loadPolicyDraftFor(selectedKey)}
                >
                  Retry
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <PolicyEditor library={library} draft={draft} />
        )}
      </div>
    </div>
  );
}
