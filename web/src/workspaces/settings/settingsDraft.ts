import type { DevExecutionConfig, WorkspaceSummary } from "../../types";
import type { WorkspaceSettingsBody } from "../api";

export interface GitHubProject {
  title: string;
  url: string;
}

/** The settings as the user edits them. Nothing is saved until they ask for it. */
export interface SettingsDraft {
  folders: string[];
  projects: GitHubProject[];
  /** The command that checks the repository in each folder, as typed. */
  checkCommands: Record<string, string>;
  /** The commands as they are saved. Only changed ones are sent, so others are not undone. */
  savedCheckCommands: Record<string, string>;
  /** A Project that was typed but not added yet. Saving adds it. */
  projectAddress: string;
  execution: DevExecutionConfig;
  /** As typed, so the field can be empty for a moment. */
  parallelTasks: string;
}

/** Changes the newest draft, so a change that comes late never undoes another one. */
export type ChangeDraft = (update: (draft: SettingsDraft) => Partial<SettingsDraft>) => void;

const DEFAULT_EXECUTION: DevExecutionConfig = {
  default_agent: { agent: "claude", model: null, thinking_level: null },
  max_parallel_tasks: 2,
  merge_strategy: "squash",
  check_automatically: true,
  require_passing_check: false,
};
const MAX_PARALLEL_TASKS = 16;
const PROJECT_URL = /^https:\/\/github\.com\/orgs\/([a-z\d-]+)\/projects\/([1-9]\d*)(?:\/views\/[1-9]\d*)?\/?(?:[?#].*)?$/i;

export function draftOf(workspace: WorkspaceSummary): SettingsDraft {
  const checkCommands = Object.fromEntries(workspace.targets.map(({ path, verify_cmd }) => [path, verify_cmd ?? ""]));
  const execution = workspace.dev_execution ?? DEFAULT_EXECUTION;
  return {
    folders: workspace.targets.map(({ path }) => path),
    checkCommands,
    savedCheckCommands: checkCommands,
    projects: workspace.github_projects ?? [],
    projectAddress: "",
    execution,
    parallelTasks: String(execution.max_parallel_tasks),
  };
}

/** What is wrong with the number of tasks, or undefined. */
export function parallelTasksError({ parallelTasks }: SettingsDraft): string | undefined {
  const count = Number(parallelTasks);
  const isValid = parallelTasks.trim() !== "" && Number.isInteger(count) && count >= 1 && count <= MAX_PARALLEL_TASKS;
  return isValid ? undefined : `Enter a whole number from 1 to ${MAX_PARALLEL_TASKS}.`;
}

/** The folders whose repository cannot be checked. */
export const foldersWithoutCheck = ({ folders, checkCommands }: SettingsDraft): string[] =>
  folders.filter((path) => !checkCommands[path]?.trim());

function changedCommands({ folders, checkCommands, savedCheckCommands }: SettingsDraft): Record<string, string> {
  const commandIn = (commands: Record<string, string>, path: string) => commands[path]?.trim() ?? "";
  const changed = folders.filter((path) => commandIn(checkCommands, path) !== commandIn(savedCheckCommands, path));
  return Object.fromEntries(changed.map((path) => [path, commandIn(checkCommands, path)]));
}

export function bodyOf(draft: SettingsDraft): WorkspaceSettingsBody {
  const { folders, projects, execution, parallelTasks } = draft;
  const { agent, model, thinking_level } = execution.default_agent;
  return {
    folders,
    projects: projects.map(({ url }) => url),
    check_commands: changedCommands(draft),
    dev_execution: {
      default_agent: { agent, model: model?.trim() || null, thinking_level: thinking_level || null },
      max_parallel_tasks: Number(parallelTasks),
      merge_strategy: execution.merge_strategy,
      check_automatically: execution.check_automatically,
      require_passing_check: execution.require_passing_check,
    },
  };
}

export const isSameDraft = (a: SettingsDraft, b: SettingsDraft): boolean =>
  a.projectAddress.trim() === b.projectAddress.trim() && JSON.stringify(bodyOf(a)) === JSON.stringify(bodyOf(b));

/** Reads the address of an organization Project, also when it points at one of its views. */
export function parseProject(address: string, known: GitHubProject[]): GitHubProject | { error: string } {
  const match = PROJECT_URL.exec(address.trim());
  if (!match) return { error: "Enter an organization Project or view URL from github.com." };
  const [, owner, number] = match;
  const url = `https://github.com/orgs/${owner.toLowerCase()}/projects/${number}`;
  if (known.some((project) => project.url === url)) return { error: "This Project is already listed." };
  return { url, title: `${owner}/projects/${number}` };
}

/** Moves the typed Project into the list. */
export function withTypedProject(draft: SettingsDraft): SettingsDraft | { error: string } {
  if (!draft.projectAddress.trim()) return draft;
  const project = parseProject(draft.projectAddress, draft.projects);
  return "error" in project ? project : { ...draft, projects: [...draft.projects, project], projectAddress: "" };
}
