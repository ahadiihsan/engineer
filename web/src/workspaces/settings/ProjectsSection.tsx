import { useState, type KeyboardEvent } from "react";
import { RiAddLine, RiGithubLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import { ADD_LINE, SettingsList, SettingsRow, SettingsSection } from "./SettingsSection";
import type { ChangeDraft, SettingsDraft } from "./settingsDraft";

interface ProjectsSectionProps {
  draft: Pick<SettingsDraft, "projects" | "projectAddress">;
  /** What is wrong with the typed address. */
  error?: string;
  onChange: ChangeDraft;
  /** Moves the typed address into the list. False when it can't be used. */
  onAdd: () => boolean;
  isDisabled?: boolean;
}

export function ProjectsSection({ draft: { projects, projectAddress }, error, onChange, onAdd, isDisabled = false }: ProjectsSectionProps) {
  const [isTyping, setTyping] = useState(false);
  const add = () => {
    if (projectAddress.trim() && onAdd()) setTyping(false);
  };
  const addOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    // Enter adds the Project; it must not save the whole form.
    event.preventDefault();
    add();
  };
  const cancel = () => {
    onChange(() => ({ projectAddress: "" }));
    setTyping(false);
  };

  return (
    <SettingsSection title="GitHub organization Projects">
      <SettingsList
        add={isTyping ? (
          <div className="flex flex-col gap-2 p-3">
            <TextField
              autoFocus
              label="Organization Project URL"
              placeholder="https://github.com/orgs/my-org/projects/12"
              value={projectAddress}
              error={error}
              isDisabled={isDisabled}
              onChange={(value) => onChange(() => ({ projectAddress: value }))}
              onKeyDown={addOnEnter}
            />
            <div className="flex gap-2">
              <Button size="small" isDisabled={isDisabled || !projectAddress.trim()} onPress={add}>Add</Button>
              <Button size="small" variant="quiet" isDisabled={isDisabled} onPress={cancel}>Cancel</Button>
            </div>
          </div>
        ) : (
          <Button variant="quiet" icon={RiAddLine} className={ADD_LINE} isDisabled={isDisabled} onPress={() => setTyping(true)}>Add Project</Button>
        )}
      >
        {projects.map(({ url, title }) => (
          <SettingsRow
            key={url}
            icon={RiGithubLine}
            title={title}
            details={url}
            isDisabled={isDisabled}
            onRemove={() => onChange((draft) => ({ projects: draft.projects.filter((project) => project.url !== url) }))}
          />
        ))}
      </SettingsList>
      <p className="text-caption font-normal text-ink-soft">GitHub repositories are detected from source folders.</p>
    </SettingsSection>
  );
}
