import { Panel } from "@xyflow/react";
import { RiCloseLine, RiErrorWarningLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { ScrollFade, type useScrollFade } from "@/ds/ScrollFade";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { readable } from "../../fields";
import type { EdgeDef } from "../../types";
import type { WorkflowDraft } from "./useWorkflowDraft";

/** The last error and the validation issues, on top of the canvas. */
export function IssuesPanel({ workflow, fade: issueFade, onEditEdge, onFocusNode }: {
  workflow: WorkflowDraft;
  fade: ReturnType<typeof useScrollFade>;
  onEditEdge: (edge: EdgeDef) => void;
  onFocusNode: (id: string) => void;
}) {
  const { draft, busy, error, setError, validation, issues, errorCount, issuesVisible, setIssuesVisible } = workflow;
  if (!error && !(validation && issuesVisible && issues.length > 0)) return null;

  return (
    <Panel position="top-right" className="mt-14 flex w-full max-w-sm flex-col gap-2">
      {error && (
        <div className="flex items-start gap-2 rounded-card border border-fail bg-fail/8 p-3 shadow-rest">
          <p role="alert" className="min-w-0 flex-1 text-compact font-normal text-fail">{error}</p>
          <IconButton icon={RiCloseLine} size="tiny" label="Dismiss error" onPress={() => setError("")} />
        </div>
      )}
      {validation && issuesVisible && issues.length > 0 && (
        <section
          aria-label="Validation issues"
          className="flex flex-col gap-2 rounded-card border border-line bg-surface p-3 shadow-rest"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RiErrorWarningLine aria-hidden className={cx("size-4 shrink-0", errorCount > 0 ? "text-fail" : "text-ink")} />
              <span role="status" className="text-compact font-semibold text-ink">
                {issues.length} validation {issues.length === 1 ? "issue" : "issues"}
              </span>
            </div>
            <IconButton icon={RiCloseLine} size="tiny" label="Dismiss validation issues" onPress={() => setIssuesVisible(false)} />
          </div>
          <div className="relative">
            <ul onScroll={issueFade.onScroll} className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pe-1">
              {issues.map((issue, index) => {
                const edge = draft.edges.find(({ id }) => id === issue.edge_id);
                const clickable = Boolean(edge || issue.node_id);
                return (
                  <li key={index} className="flex items-start gap-2 rounded-control bg-ground p-2 text-compact font-normal">
                    <Tag tone={issue.severity === "error" ? "fail" : "strong"} className="shrink-0 rounded-full px-2">
                      {readable(issue.severity)}
                    </Tag>
                    {clickable ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (edge) onEditEdge(edge);
                          else if (issue.node_id) onFocusNode(issue.node_id);
                        }}
                        className="cursor-pointer text-start text-caption text-ink hover:underline outline-none focus-visible:ring-2 focus-visible:ring-ink"
                      >
                        {issue.message}
                      </button>
                    ) : (
                      <span className="text-caption font-normal text-ink-soft">{issue.message}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            <ScrollFade progress={issueFade.progress} />
          </div>
        </section>
      )}
    </Panel>
  );
}
