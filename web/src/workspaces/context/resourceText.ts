import type { State } from "@/ds/Status";
import type { ActiveModelInfo, ResourceEntry, ResourceSourceKind, ResourceVectorStatus } from "../../types";

export const STATUS: Record<ResourceVectorStatus, { state: State; label: string }> = {
  synced: { state: "done", label: "Indexed" },
  indexing: { state: "live", label: "Indexing" },
  unindexed: { state: "idle", label: "Not indexed" },
  stale: { state: "idle", label: "Changed since" },
  missing: { state: "failed", label: "File missing" },
  error: { state: "failed", label: "Failed" },
};

export const SOURCE: Record<ResourceSourceKind, string> = {
  uploaded: "Uploaded",
  workspace_file: "Workspace file",
  directory_file: "Project folder",
  attachment: "Attachment",
};

export const canIndex = ({ status }: ResourceEntry): boolean => status === "unindexed" || status === "stale" || status === "error";

export const modelText = ({ model, dimensions }: ActiveModelInfo): string => `${model}, ${dimensions} dimensions`;

export function whenText(time?: string | null): string {
  if (!time) return "never";
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString();
}
