import type {
  ContextResourcesResponse,
  DevExecutionConfig,
  DirectoryFilePreview,
  DirectoryListResponse,
  ResourceEntry,
  WorkspaceFilesResponse,
} from "../types";
import { fileToBase64 } from "../utils/attachments";
import { request } from "../utils/request";

const at = (workspace: string, path = "") => `/api/workspaces/${encodeURIComponent(workspace)}${path}`;

export interface NewWorkspace {
  id?: string;
  target_path?: string;
  base_branch?: string;
  verify_cmd?: string;
}

export interface WorkspaceSettingsBody {
  folders: string[];
  /** Addresses of GitHub organization Projects. */
  projects: string[];
  /** The command that checks each folder's repository. An empty one removes it. */
  check_commands: Record<string, string>;
  dev_execution: DevExecutionConfig;
}

export type LinkableFile =
  | { source_kind: "attachment" | "workspace_file"; path: string }
  | { source_kind: "directory_file"; target_id: string; path: string };

/** A file or folder inside one of the project folders. */
export interface FolderPath {
  target: string;
  path: string;
}

export const addWorkspace = (workspace: NewWorkspace) =>
  request<{ id: string }>("/api/workspaces", { method: "POST", body: workspace, failure: "Could not add the workspace." });

export const removeWorkspace = (id: string) =>
  request<void>(at(id), { method: "DELETE", failure: `Could not remove ${id}.` });

export const saveSettings = (id: string, settings: WorkspaceSettingsBody) =>
  request<void>(at(id, "/settings"), { method: "PUT", body: settings, failure: "Could not save the settings." });

export const openFolder = (id: string) =>
  request<void>(at(id, "/open-folder"), { method: "POST", body: {}, failure: "Could not open the folder." });

/** Opens the folder dialog of this computer. Null when the user cancels it. */
export const pickFolder = (id?: string) =>
  request<string | null>(id ? at(id, "/pick-folder") : "/api/pick-folder", {
    method: "POST",
    body: {},
    failure: "Could not open the folder picker.",
  });

/** The GitHub repository of a folder as `owner/name`, or null. */
export const repositoryOf = (id: string, path: string) =>
  request<string | null>(at(id, "/folder-repository"), { method: "POST", body: { path } });

export const listFiles = (id: string, signal?: AbortSignal) =>
  request<WorkspaceFilesResponse>(at(id, "/files"), { signal, failure: "Could not load the files." });

export const deleteFile = (url: string) =>
  request<void>(url, { method: "DELETE", failure: "Could not delete the file." });

export async function readFile(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Could not load this file.");
  return response.text();
}

/** What is in a folder. Without one, only the project folders themselves. */
export const listFolder = (id: string, folder?: FolderPath, signal?: AbortSignal) =>
  request<DirectoryListResponse>(
    at(id, `/directory${folder ? `?${new URLSearchParams({ target_id: folder.target, path: folder.path })}` : ""}`),
    { signal, failure: "Could not open the folder." },
  );

/** The text of a file, found by its place or by a path an agent mentioned. */
export const previewFile = (id: string, file: FolderPath | { reference: string }, signal?: AbortSignal) =>
  request<DirectoryFilePreview>(
    at(id, `/directory/file?${new URLSearchParams("reference" in file ? { abs_path: file.reference } : { target_id: file.target, path: file.path })}`),
    { signal, failure: "Could not open the file." },
  );

export const listContext = (id: string, signal?: AbortSignal) =>
  request<ContextResourcesResponse>(at(id, "/context-resources"), { signal, failure: "Could not load the context." });

export const addToContext = (id: string, file: LinkableFile) =>
  request<void>(at(id, "/context-resources/link"), {
    method: "POST",
    body: file,
    failure: "Could not add the file to the context.",
  });

/** Files that were uploaded here exist nowhere else, so those are deleted. */
export const removeFromContext = (id: string, { id: resource, source_kind }: Pick<ResourceEntry, "id" | "source_kind">) =>
  request<void>(at(id, `/context-resources/${encodeURIComponent(resource)}${source_kind === "uploaded" ? "?delete_file=true" : ""}`), {
    method: "DELETE",
    failure: "Could not take the file out of the context.",
  });

export const uploadToContext = async (id: string, file: File) =>
  request<void>(at(id, "/context-resources/upload"), {
    method: "POST",
    body: { filename: file.name, data_base64: await fileToBase64(file) },
    failure: `Could not upload ${file.name}.`,
  });

export const indexContext = (id: string, options: { resource_ids?: string[]; force_rebuild?: boolean } = {}) =>
  request<void>(at(id, "/context-resources/sync"), { method: "POST", body: options, failure: "Could not index the files." });

export const dropMissingFromContext = (id: string) =>
  request<void>(at(id, "/context-resources/prune-missing"), { method: "POST", failure: "Could not remove the missing files." });

export const openContextFolder = (id: string) =>
  request<void>(at(id, "/context-resources/open-folder"), { method: "POST", failure: "Could not open the folder." });
