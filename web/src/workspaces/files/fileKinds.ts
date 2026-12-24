import type { WorkspaceFileItem } from "../../types";

/** The id the server gives files that belong to no work item. */
const NO_WORK_ITEM = "__workspace__";
const CHAT_ATTACHMENTS = ".workspace/attachments/";

export const isChatAttachment = (file: WorkspaceFileItem): boolean => file.relative_path.startsWith(CHAT_ATTACHMENTS);

/** The work item a file belongs to, if any. */
export const workItemOf = (file: WorkspaceFileItem): string | null =>
  file.work_item_id === NO_WORK_ITEM ? null : file.work_item_id;

export const isAttachment = (file: WorkspaceFileItem): boolean => workItemOf(file) !== null || isChatAttachment(file);

export const isMarkdown = ({ filename, mime_type }: WorkspaceFileItem): boolean =>
  mime_type === "text/markdown" || /\.(md|markdown)$/i.test(filename);

export const canPreview = (file: WorkspaceFileItem): boolean =>
  file.is_image || isMarkdown(file) || file.mime_type === "text/plain" || /\.txt$/i.test(file.filename);

/** ecplane's own list of context files. Deleting it by hand would lose the context. */
export const isInternal = (file: WorkspaceFileItem): boolean => file.relative_path === ".workspace/context_resources.json";
