import { useState, type KeyboardEvent } from "react";
import { RiAddLine, RiGithubLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import { SettingsRow, SettingsSection } from "./SettingsSection";
import { parseProject, type GitHubProject } from "./settingsDraft";

interface ProjectsSectionProps {
  projects: GitHubProject[];
  onChange: (projects: GitHubProject[]) => void;
  isDisabled: boolean;
}

export function ProjectsSection({ projects, onChange, isDisabled }: ProjectsSectionProps) {
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");

  const add = () => {
    const project = parseProject(address, projects);
    if ("error" in project) {
      setError(project.error);
      return;
    }
    onChange([...projects, project]);
    setAddress("");
  };
  const addOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    // Enter adds the Project; it must not save the whole form.
    event.preventDefault();
    add();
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
              onRemove={() => onChange(projects.filter(({ url }) => url !== project.url))}
            />
          ))}
        </ul>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            label="Project address"
            placeholder="https://github.com/orgs/my-org/projects/12"
            value={address}
            error={error}
            isDisabled={isDisabled}
            onChange={(value) => {
              setAddress(value);
              setError("");
            }}
            onKeyDown={addOnEnter}
          />
        </div>
        <Button icon={RiAddLine} className="mt-6.5" isDisabled={isDisabled || !address.trim()} onPress={add}>Add</Button>
      </div>
    </SettingsSection>
  );
}
