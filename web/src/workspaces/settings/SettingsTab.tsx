import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import type { WorkspaceSummary } from "../../types";
import { useAction } from "../../utils/useAction";
import { saveSettings } from "../api";
import { ExecutionSection } from "./ExecutionSection";
import { FoldersSection } from "./FoldersSection";
import { ProjectsSection } from "./ProjectsSection";
import { bodyOf, draftOf, isSameDraft, parallelTasksError, type SettingsDraft } from "./settingsDraft";

interface SettingsTabProps {
  workspace: WorkspaceSummary;
  /** Loads the workspaces again. */
  onChanged: () => Promise<void>;
  onDirtyChange: (isDirty: boolean) => void;
}

/** The settings of one workspace. Changes wait in a draft until they are saved. */
export function SettingsTab({ workspace, onChanged, onDirtyChange }: SettingsTabProps) {
  const saved = draftOf(workspace);
  // Null follows what is saved, so a branch switched elsewhere shows up here too.
  const [edited, setEdited] = useState<SettingsDraft | null>(null);
  const [isSaved, setSaved] = useState(false);
  const saving = useAction();
  const draft = edited ?? saved;
  const isDirty = !isSameDraft(draft, saved);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const change = (part: Partial<SettingsDraft>) => {
    setSaved(false);
    setEdited({ ...draft, ...part });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!isDirty || parallelTasksError(draft)) return;
    const worked = await saving.run(async () => {
      await saveSettings(workspace.id, bodyOf(draft));
      await onChanged();
    });
    if (!worked) return;
    setEdited(null);
    setSaved(true);
  };

  return (
    <form onSubmit={(event) => void save(event)} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-8">
          <FoldersSection
            workspace={workspace}
            folders={draft.folders}
            onChange={(folders) => change({ folders })}
            onBranchSwitched={() => void onChanged()}
            isDisabled={saving.isPending}
          />
          <ProjectsSection projects={draft.projects} onChange={(projects) => change({ projects })} isDisabled={saving.isPending} />
          <ExecutionSection draft={draft} onChange={change} isDisabled={saving.isPending} />
          <p className="wrap-anywhere text-caption font-normal text-ink-soft">Workspace files are kept in {workspace.artifacts_dir}</p>
        </div>
      </div>
      <div className="flex min-h-15 shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-2">
        {saving.error && <Notice tone="error" className="me-auto">{saving.error}</Notice>}
        <span role="status" className="text-caption text-ink-soft">{isDirty ? "Not saved yet" : isSaved ? "Saved" : ""}</span>
        <Button isDisabled={!isDirty || saving.isPending} onPress={() => setEdited(null)}>Undo changes</Button>
        <Button type="submit" variant="primary" isDisabled={!isDirty || Boolean(parallelTasksError(draft))} isPending={saving.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
