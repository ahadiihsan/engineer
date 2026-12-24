import { useEffect, useRef, useState } from "react";
import { RiFolder3Line, RiFolderAddLine, RiGithubLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Tag } from "@/ds/Tag";
import { WorkspaceBranchPicker } from "../../components/WorkspaceBranchPicker";
import type { WorkspaceSummary } from "../../types";
import { useAction } from "../../utils/useAction";
import { pickFolder, repositoryOf } from "../api";
import { folderName } from "../folderName";
import type { ChangeDraft } from "./settingsDraft";
import { SettingsRow, SettingsSection } from "./SettingsSection";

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

interface FoldersSectionProps {
  workspace: WorkspaceSummary;
  folders: string[];
  onChange: ChangeDraft;
  onBranchSwitched: () => void;
  isDisabled: boolean;
}

export function FoldersSection({ workspace, folders, onChange, onBranchSwitched, isDisabled }: FoldersSectionProps) {
  const [notice, setNotice] = useState("");
  const picking = useAction();
  const repositories = useRepositories(workspace.id, folders);
  const [first] = workspace.targets;

  const newest = useRef(folders);
  newest.current = folders;
  const add = () =>
    picking.run(async () => {
      setNotice("");
      const path = await pickFolder(workspace.id);
      if (!path) return;
      // The list may have changed while the folder was picked.
      if (newest.current.includes(path)) setNotice("This folder is already in the list.");
      else onChange((draft) => ({ folders: [...draft.folders, path] }));
    });

  return (
    <SettingsSection title="Project folders" description="Agents work in the first folder unless a task says otherwise.">
      <div className="rounded-card border border-line">
        {folders.length > 0 && (
          <ul className="divide-y divide-line border-b border-line">
            {folders.map((path, index) => (
              <SettingsRow
                key={path}
                icon={RiFolder3Line}
                title={folderName(path)}
                details={path}
                isDisabled={isDisabled}
                onRemove={() => onChange((draft) => ({ folders: draft.folders.filter((folder) => folder !== path) }))}
              >
                {repositories[path] && (
                  <a
                    href={`https://github.com/${repositories[path]}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hidden items-center gap-1 rounded-md text-caption text-ink-soft hover:text-ink sm:inline-flex"
                  >
                    <RiGithubLine aria-hidden className="size-4" />
                    {repositories[path]}
                  </a>
                )}
                {index === 0 && <Tag>First</Tag>}
              </SettingsRow>
            ))}
          </ul>
        )}
        <div className="p-2">
          <Button variant="quiet" icon={RiFolderAddLine} isDisabled={isDisabled} isPending={picking.isPending} onPress={() => void add()}>
            Add folder
          </Button>
        </div>
      </div>
      {(picking.error || notice) && <Notice tone="error">{picking.error || notice}</Notice>}
      {first && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body text-ink-soft">New branches for work items start from the branch that is open here.</p>
          <WorkspaceBranchPicker
            workspace={workspace.id}
            variant="default"
            currentBranch={first.current_branch ?? first.base_branch}
            onSwitched={onBranchSwitched}
          />
        </div>
      )}
    </SettingsSection>
  );
}
