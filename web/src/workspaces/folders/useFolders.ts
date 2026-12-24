import { useCallback, useMemo, useRef, useState } from "react";
import type { DirectoryEntry } from "../../types";
import { messageOf } from "../../utils/request";
import { useLoaded } from "../../utils/useLoaded";
import { listFolder, type FolderPath } from "../api";

export interface TreeNode extends FolderPath {
  key: string;
  name: string;
  /** Set for everything below a project folder. */
  entry?: DirectoryEntry;
  isFolder: boolean;
  isMissing: boolean;
  /** Undefined until the folder was opened. */
  children?: TreeNode[];
}

export const keyOf = ({ target, path }: FolderPath): string => JSON.stringify([target, path]);
const placeOf = (key: string): FolderPath => {
  const [target, path] = JSON.parse(key) as [string, string];
  return { target, path };
};

/** Every folder on the way to a file, from the project folder down. */
function foldersAbove({ target, path }: FolderPath): FolderPath[] {
  const parts = path.split("/").slice(0, -1);
  return [{ target, path: "" }, ...parts.map((_, index) => ({ target, path: parts.slice(0, index + 1).join("/") }))];
}

/** The project folders of a workspace as a tree. A folder is read when it is opened. */
export function useFolders(workspace: string, filter: string) {
  const roots = useLoaded((signal) => listFolder(workspace, undefined, signal));
  const [entries, setEntries] = useState<Record<string, DirectoryEntry[]>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  const asked = useRef(new Set<string>());

  const read = useCallback(async (folder: FolderPath) => {
    const key = keyOf(folder);
    asked.current.add(key);
    try {
      const { entries: found } = await listFolder(workspace, folder);
      setEntries((prev) => ({ ...prev, [key]: found }));
      setError("");
    } catch (cause) {
      asked.current.delete(key); // Opening it again tries again.
      setError(messageOf(cause));
    }
  }, [workspace]);

  const expand = useCallback((keys: Iterable<string>) => {
    const next = new Set(keys);
    setExpanded(next);
    for (const key of next) if (!asked.current.has(key)) void read(placeOf(key));
  }, [read]);

  /** Opens the folders above a file, so it can be seen. */
  const reveal = useCallback((file: FolderPath) => {
    const above = foldersAbove(file);
    setExpanded((prev) => new Set([...prev, ...above.map(keyOf)]));
    for (const folder of above) if (!asked.current.has(keyOf(folder))) void read(folder);
  }, [read]);

  /** Reads the folder of a file again after the file changed. */
  const refreshAround = useCallback((file: FolderPath) => read(foldersAbove(file).at(-1) ?? file), [read]);

  const tree = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const childrenOf = (folder: FolderPath): TreeNode[] | undefined =>
      entries[keyOf(folder)]
        ?.filter(({ is_dir, path }) => is_dir || path.toLowerCase().includes(needle))
        .map((entry) => {
          const place = { target: entry.target_id, path: entry.path };
          return {
            ...place, entry, key: keyOf(place), name: entry.name, isFolder: entry.is_dir, isMissing: false,
            children: entry.is_dir ? childrenOf(place) : undefined,
          };
        });
    return (roots.data?.roots ?? []).map(({ target_id, name, exists }): TreeNode => {
      const place = { target: target_id, path: "" };
      return { ...place, key: keyOf(place), name, isFolder: true, isMissing: !exists, children: childrenOf(place) };
    });
  }, [roots.data, entries, filter]);

  return { tree, expanded, expand, reveal, refreshAround, isLoading: roots.isLoading && !roots.data, error: error || roots.error };
}
