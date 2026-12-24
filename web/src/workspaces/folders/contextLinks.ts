import type { ResourceEntry } from "../../types";
import type { FolderPath } from "../api";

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
