import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "@/ds/Button";
import { Select } from "@/ds/Select";
import { ChecksSection } from "../settings/ChecksSection";
import { ExecutionSection } from "../settings/ExecutionSection";
import { FoldersSection } from "../settings/FoldersSection";
import { ProjectsSection } from "../settings/ProjectsSection";
import type { ChangeDraft, SettingsDraft } from "../settings/settingsDraft";
import { StorageSection } from "../settings/StorageSection";

const meta: Meta = {
  title: "Workspaces/Settings",
  decorators: [(Story) => <div className="max-w-3xl"><Story /></div>],
};
export default meta;
type Story = StoryObj;

const nothing = () => {};
const DRAFT: SettingsDraft = {
  folders: ["/code/shop", "/code/shop-emails"],
  savedCheckCommands: {},
  checkCommands: { "/code/shop": "npm ci && npm test" },
  projects: [{ title: "Shop roadmap", url: "https://github.com/orgs/example/projects/3" }],
  projectAddress: "",
  execution: { default_agent: { agent: "claude", model: null, thinking_level: null }, max_parallel_tasks: 2, merge_strategy: "squash", check_automatically: true, require_passing_check: false },
  parallelTasks: "2",
};

function useDemoDraft() {
  const [draft, setDraft] = useState(DRAFT);
  const change: ChangeDraft = (update) => setDraft((prev) => ({ ...prev, ...update(prev) }));
  return { draft, change };
}

export const Storage: Story = {
  render: () => <StorageSection path="~/.engineer/workspaces/shop" onOpenFolder={nothing} onManageFiles={nothing} />,
};

function FoldersDemo() {
  const { draft, change } = useDemoDraft();
  return (
    <FoldersSection
      folders={draft.folders}
      repositories={{ "/code/shop": "example/shop" }}
      branchControl={draft.folders.length > 0 && <Button size="small">main</Button>}
      onAdd={() => change(({ folders }) => ({ folders: [...folders, `/code/folder-${folders.length + 1}`] }))}
      onRemove={(path) => change(({ folders }) => ({ folders: folders.filter((folder) => folder !== path) }))}
    />
  );
}
export const SourceFolders: Story = { render: () => <FoldersDemo /> };

function ProjectsDemo() {
  const { draft, change } = useDemoDraft();
  const add = () => {
    change(({ projects, projectAddress: url }) => ({ projects: [...projects, { title: url, url }], projectAddress: "" }));
    return true;
  };
  return <ProjectsSection draft={draft} onChange={change} onAdd={add} />;
}
export const Projects: Story = { render: () => <ProjectsDemo /> };

function ExecutionDemo() {
  const { draft, change } = useDemoDraft();
  return (
    <ExecutionSection
      draft={draft}
      onChange={change}
      renderModelControl={() => (
        <Select label="Model" options={[{ id: "default", label: "Agent default" }]} value="default" onChange={nothing} />
      )}
    />
  );
}
function ChecksDemo() {
  const { draft, change } = useDemoDraft();
  return <ChecksSection draft={draft} onChange={change} />;
}
export const Checks: Story = { render: () => <ChecksDemo /> };

export const DevExecution: Story = { render: () => <ExecutionDemo /> };
