import { useEffect, useRef, useState, type FormEvent } from "react";
import { RiArrowLeftLine, RiArrowRightSLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { WorkspaceBranchPicker } from "../../components/WorkspaceBranchPicker";
import type { WorkspaceSummary } from "../../types";
import { useAction } from "../../utils/useAction";
import { openFolder, saveSettings } from "../api";
import { ChecksSection } from "./ChecksSection";
import { DefaultModel } from "./DefaultModel";
import { ExecutionSection } from "./ExecutionSection";
import { FoldersSection } from "./FoldersSection";
import { ProjectsSection } from "./ProjectsSection";
import { bodyOf, draftOf, isSameDraft, parallelTasksError, withTypedProject, type ChangeDraft, type SettingsDraft } from "./settingsDraft";
import { StorageSection } from "./StorageSection";
import { useSourceFolders } from "./useSourceFolders";

interface SettingsPanelProps {
  workspace: WorkspaceSummary;
  /** Loads the workspaces again. False when that failed. */
  onChanged: () => Promise<boolean>;
  onDirtyChange: (isDirty: boolean) => void;
  onManageFiles: () => void;
  onBack: () => void;
  onSaved: () => void;
}

/** What the user edits. Changes wait in a draft until they are saved. */
function useDraft(workspace: WorkspaceSummary) {
  const saved = draftOf(workspace);
  // Null follows what is saved, so a branch switched elsewhere shows up here too.
  const [edited, setEdited] = useState<SettingsDraft | null>(null);
  const [projectError, setProjectError] = useState("");
  const draft = edited ?? saved;

  const newestSaved = useRef(saved);
  newestSaved.current = saved;
  const change: ChangeDraft = (update) => {
    setProjectError("");
    setEdited((prev) => {
      const newest = prev ?? newestSaved.current;
      return { ...newest, ...update(newest) };
    });
  };
  /** The draft with the typed Project in its list, or null when its address is wrong. */
  const addProject = (): SettingsDraft | null => {
    const next = withTypedProject(draft);
    if ("error" in next) {
      setProjectError(next.error);
      return null;
    }
    change(() => next);
    return next;
  };
  return { draft, change, addProject, projectError, isDirty: !isSameDraft(draft, saved) };
}

/** The settings of one workspace. Give it a `key`, so another workspace starts fresh. */
export function SettingsPanel({ workspace, onChanged, onDirtyChange, onManageFiles, onBack, onSaved }: SettingsPanelProps) {
  const { id, artifacts_dir, targets: [primary] } = workspace;
  const { draft, change, addProject, projectError, isDirty } = useDraft(workspace);
  const folders = useSourceFolders(id, draft.folders, change);
  const opening = useAction();
  const saving = useAction();
  const isDisabled = saving.isPending;
  // While a folder is picked, a save would leave it out.
  const canSave = isDirty && !folders.isPicking && !parallelTasksError(draft);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // Something else may be open by the time a save ends.
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    const next = addProject();
    if (!next) return;
    const worked = await saving.run(async () => {
      await saveSettings(id, bodyOf(next));
      if (!(await onChanged())) throw new Error("The settings are saved, but could not be loaded again.");
    });
    if (worked && isOpen.current) onSaved();
  };

  return (
    <form onSubmit={(event) => void save(event)} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
        <Button size="small" variant="quiet" icon={RiArrowLeftLine} className="-ms-2" onPress={onBack}>Back to chat</Button>
        <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-ink-soft rtl:rotate-180" />
        <span className="truncate text-label text-ink">{id} settings</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-3xl flex-col gap-5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="truncate text-title text-ink">{id}</h2>
            <p className="font-mono text-caption font-normal wrap-anywhere text-ink-soft">{artifacts_dir}</p>
          </div>
          <StorageSection
            path={artifacts_dir}
            error={opening.error}
            isOpening={opening.isPending}
            onOpenFolder={() => void opening.run(() => openFolder(id))}
            onManageFiles={onManageFiles}
          />
          <FoldersSection
            folders={draft.folders}
            repositories={folders.repositories}
            error={folders.error}
            isPicking={folders.isPicking}
            isDisabled={isDisabled}
            onAdd={folders.add}
            onRemove={folders.remove}
            branchControl={primary && (
              <WorkspaceBranchPicker
                workspace={id}
                variant="default"
                currentBranch={primary.current_branch ?? primary.base_branch}
                onSwitched={() => void onChanged()}
              />
            )}
          />
          <ProjectsSection draft={draft} error={projectError} onChange={change} onAdd={() => addProject() !== null} isDisabled={isDisabled} />
          <ExecutionSection
            draft={draft}
            onChange={change}
            isDisabled={isDisabled}
            renderModelControl={(labelId) => (
              <DefaultModel agent={draft.execution.default_agent} labelId={labelId} onChange={change} isDisabled={isDisabled} />
            )}
          />
          <ChecksSection draft={draft} onChange={change} isDisabled={isDisabled} />
          {saving.error && <Notice tone="error">{saving.error}</Notice>}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-6 py-3">
        <Button isDisabled={isDisabled} onPress={onBack}>Back to chat</Button>
        <Button type="submit" variant="primary" isDisabled={!canSave} isPending={saving.isPending}>Save changes</Button>
      </div>
    </form>
  );
}
