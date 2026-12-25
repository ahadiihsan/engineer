import type { State } from "@/ds/Status";
import type { ActiveModelInfo, ResourceEntry, ResourceSourceKind, ResourceVectorStatus } from "../../types";

export const STATUS: Record<ResourceVectorStatus, { state: State; label: string }> = {
  synced: { state: "done", label: "Synced" },
  indexing: { state: "live", label: "Indexing" },
  unindexed: { state: "idle", label: "Unindexed" },
  stale: { state: "idle", label: "Stale" },
  missing: { state: "failed", label: "Missing" },
  error: { state: "failed", label: "Error" },
};

export const SOURCE: Record<ResourceSourceKind, string> = {
  uploaded: "Uploaded",
  workspace_file: "Workspace File",
  directory_file: "Directory",
  attachment: "Attachment",
};

export const canSync = ({ status }: ResourceEntry): boolean => status === "unindexed" || status === "stale" || status === "error";

export const modelText = ({ backend, model, dimensions }: ActiveModelInfo): string =>
  [backend === "open_ai_compat" ? "openai-compatible" : backend, model, `${dimensions}d`].join(" · ");

export function whenText(time?: string | null): string {
  if (!time) return "Never";
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString();
}
