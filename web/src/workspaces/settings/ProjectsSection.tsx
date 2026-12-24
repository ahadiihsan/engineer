import type { KeyboardEvent } from "react";
import { RiAddLine, RiGithubLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import { SettingsRow, SettingsSection } from "./SettingsSection";
import type { ChangeDraft, SettingsDraft } from "./settingsDraft";

interface ProjectsSectionProps {
  draft: SettingsDraft;
  /** What is wrong with the typed address. */
  error: string;
  onChange: ChangeDraft;
  /** Moves the typed address into the list. */
  onAdd: () => void;
  isDisabled: boolean;
}

export function ProjectsSection({ draft: { projects, projectAddress }, error, onChange, onAdd, isDisabled }: ProjectsSectionProps) {
  const addOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    // Enter adds the Project; it must not save the whole form.
    event.preventDefault();
    if (projectAddress.trim()) onAdd();
  };

  return (
    <SettingsSection title="GitHub Projects" description="Work items can be read from the Projects of an organization.">
      {projects.length > 0 && (
        <ul className="divide-y divide-line rounded-card border border-line">
          {projects.map((project) => (
            <SettingsRow
              key={project.url}
              icon={RiGithubLine}
              title={project.title}
              details={project.url}
              isDisabled={isDisabled}
              onRemove={() => onChange((draft) => ({ projects: draft.projects.filter(({ url }) => url !== project.url) }))}
            />
          ))}
        </ul>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            label="Project address"
            placeholder="https://github.com/orgs/my-org/projects/12"
            value={projectAddress}
            error={error}
            isDisabled={isDisabled}
            onChange={(value) => onChange(() => ({ projectAddress: value }))}
            onKeyDown={addOnEnter}
          />
        </div>
        <Button icon={RiAddLine} className="mt-6.5" isDisabled={isDisabled || !projectAddress.trim()} onPress={onAdd}>Add</Button>
      </div>
    </SettingsSection>
  );
}
