import { useId, type ReactNode } from "react";
import { Switch } from "@/ds/Switch";
import { TextField } from "@/ds/TextField";
import type { DevExecutionConfig } from "../../types";
import { folderName } from "../folderName";
import { SettingsCard, SettingsSection } from "./SettingsSection";
import { foldersWithoutCheck, type ChangeDraft, type SettingsDraft } from "./settingsDraft";

interface ChecksSectionProps {
  draft: SettingsDraft;
  onChange: ChangeDraft;
  isDisabled?: boolean;
}

interface SwitchCardProps {
  title: string;
  help: ReactNode;
  isSelected: boolean;
  isDisabled?: boolean;
  onChange: (isSelected: boolean) => void;
}

function SwitchCard({ title, help, ...control }: SwitchCardProps) {
  const helpId = useId();
  return (
    <SettingsCard title={title} details={<span id={helpId} className="text-caption font-normal text-ink-soft">{help}</span>}>
      <Switch aria-label={title} aria-describedby={helpId} {...control} />
    </SettingsCard>
  );
}

/** How the merged work of an ICM run is checked before it is integrated. */
export function ChecksSection({ draft, onChange, isDisabled }: ChecksSectionProps) {
  const { folders, checkCommands, savedCheckCommands, execution } = draft;
  const missing = foldersWithoutCheck(draft);
  const set = (change: Partial<DevExecutionConfig>) => onChange((prev) => ({ execution: { ...prev.execution, ...change } }));
  /** The whole path where two folders have the same name. */
  const nameOf = (path: string) => {
    const name = folderName(path);
    return folders.filter((other) => folderName(other) === name).length > 1 ? path : name;
  };
  const hintFor = (path: string) => {
    if (!missing.includes(path)) return undefined;
    return execution.require_passing_check
      ? "Without a command, runs in this repository cannot be integrated."
      : "Without a command, ecplane does not check this repository.";
  };

  return (
    <SettingsSection title="Checks">
      {folders.length > 0 && (
        <div className="grid gap-3 rounded-card border border-line bg-surface shadow-rest p-3">
          {folders.map((path) => (
            <TextField
              key={path}
              label={`Check command for ${nameOf(path)}`}
              placeholder="e.g. npm ci && npm test"
              isMono
              rows={savedCheckCommands[path]?.includes("\n") ? 3 : 1}
              value={checkCommands[path] ?? ""}
              hint={hintFor(path)}
              isDisabled={isDisabled}
              onChange={(command) => onChange((prev) => ({ checkCommands: { ...prev.checkCommands, [path]: command } }))}
            />
          ))}
          <p className="text-caption font-normal text-ink-soft">
            Runs in a clean copy of the merged code, so it has to install what it needs.
          </p>
        </div>
      )}
      <SwitchCard
        title="Run the check automatically"
        help="Checks the code of an ICM run when its last task is merged, and again after more work is merged."
        isSelected={execution.check_automatically}
        isDisabled={isDisabled}
        onChange={(check_automatically) => set({ check_automatically })}
      />
      <SwitchCard
        title="Require a passing check before integrating"
        help="An ICM run is only integrated when its current code passed the check."
        isSelected={execution.require_passing_check}
        isDisabled={isDisabled}
        onChange={(require_passing_check) => set({ require_passing_check })}
      />
    </SettingsSection>
  );
}
