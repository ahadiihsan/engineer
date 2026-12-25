import { useEffect, useRef, useState } from "react";
import { useAction } from "../../utils/useAction";
import { pickFolder, repositoryOf } from "../api";
import type { ChangeDraft } from "./settingsDraft";

/** Finds out which GitHub repository each folder belongs to. */
function useRepositories(workspace: string, folders: string[]): Record<string, string | null> {
  const [repositories, setRepositories] = useState<Record<string, string | null>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const path of folders.filter((folder) => !asked.current.has(folder))) {
      asked.current.add(path);
      repositoryOf(workspace, path)
        .catch(() => null) // Only extra information: the folder works without it.
        .then((repository) => setRepositories((prev) => ({ ...prev, [path]: repository })));
    }
  }, [workspace, folders]);
  return repositories;
}

/** The folders in the draft: adds one with the folder dialog of this computer, or takes one out. */
export function useSourceFolders(workspace: string, folders: string[], onChange: ChangeDraft) {
  const [notice, setNotice] = useState("");
  const picking = useAction();
  const repositories = useRepositories(workspace, folders);
  const newest = useRef(folders);
  newest.current = folders;

  return {
    repositories,
    isPicking: picking.isPending,
    error: picking.error || notice,
    add: () =>
      void picking.run(async () => {
        setNotice("");
        const path = await pickFolder(workspace);
        if (!path) return;
        // The list may have changed while the folder was picked.
        if (newest.current.includes(path)) setNotice("This folder is already listed.");
        else onChange((draft) => ({ folders: [...draft.folders, path] }));
      }),
    remove: (path: string) => {
      setNotice("");
      onChange((draft) => ({ folders: draft.folders.filter((folder) => folder !== path) }));
    },
  };
}
