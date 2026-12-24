import type { LocalFileCitation } from "../components/RichMarkdown";
import type { RightPanelTab } from "../components/WorkspaceRightPanel";
import type { ChatCitation } from "../types";
import { folderName as lastPart } from "../workspaces/folderName";

/** The path without a line number such as `#L3` or `:3-8`. */
const withoutLines = (path: string): string => path.trim().split("#")[0].replace(/:\d+(?:-\d+)?(?::\d+)?$/, "");

function lineNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.trunc(value) : undefined;
}

export const changesTab = (workspace: string, focusFileKey?: string): RightPanelTab => ({
  id: `diff:${workspace}`,
  kind: "diff",
  title: "Changes",
  workspace,
  focusFileKey,
});

export function fileTab(workspace: string, { ref, line, endLine }: LocalFileCitation): RightPanelTab {
  const path = withoutLines(ref);
  return { id: `file:${path}`, kind: "file", title: lastPart(path) || path, workspace, fileRef: ref, line, endLine };
}

/** The tab for a numbered source under an answer, or null when it points at nothing. */
export function citationTab(workspace: string, citation: ChatCitation): RightPanelTab | null {
  const resourceId = citation.resource_id?.trim() || undefined;
  const path = withoutLines(citation.path ?? "");
  if (!resourceId && !path) return null;
  const name = citation.title?.trim();
  const file = lastPart(path);
  const line = lineNumber(citation.start_line);
  const end = lineNumber(citation.end_line);
  return {
    id: resourceId ? `res:${resourceId}` : `file:${path}`,
    kind: "file",
    title: (resourceId ? name || file || resourceId : file || name) || path,
    workspace,
    fileRef: path || undefined,
    line,
    endLine: line && end ? Math.max(line, end) : end,
    resourceId,
  };
}
