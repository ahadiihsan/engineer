import type { ResourceEntry } from "../../types";
import { addToContext, removeFromContext, type FolderPath } from "../api";

/** The server's name for files of the workspace itself, outside the project folders. */
export const OWN_FILES = "__workspace__";
const UPLOADS = ".workspace/resources/";

/** Finds a file in the context. */
export function resourceOf(context: ResourceEntry[] | undefined, { target, path }: FolderPath): ResourceEntry | undefined {
  return context?.find(({ source_kind, target_id, path: linked }) => {
    if (source_kind === "directory_file") return target_id === target && linked === path;
    return target === OWN_FILES && (source_kind === "uploaded" ? UPLOADS + linked : linked) === path;
  });
}

/** Links a file that is not in the context yet, and unlinks one that is. The file itself stays. */
export function toggleLink(workspace: string, { target, path }: FolderPath, resource: ResourceEntry | undefined): Promise<void> {
  if (resource) return removeFromContext(workspace, resource);
  return addToContext(workspace, target === OWN_FILES ? { source_kind: "workspace_file", path } : { source_kind: "directory_file", target_id: target, path });
}
