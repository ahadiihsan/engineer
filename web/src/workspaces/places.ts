import type { LocalFileCitation } from "../components/RichMarkdown";

export type WorkspaceTab = "folders" | "files" | "attachments" | "context" | "settings";

/** An open workspace and the part of it that is shown. */
export interface WorkspacePlace {
  id: string;
  tab: WorkspaceTab;
  /** A file to open in the folders. */
  file?: LocalFileCitation | null;
}
