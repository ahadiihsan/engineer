import type { PendingApproval } from "../types";

export interface PermissionText {
  /** What the agent wants to do, in words. */
  title: string;
  /** Everything it would do that with: a command, the text of a document, each value it would change. */
  facts: string[];
  /** Facts that run as they are, so every character of them counts. */
  isCode: boolean;
  /** The tool's own name, which decides what really runs. */
  tool: string;
}

type Input = Record<string, unknown>;
interface Action {
  title: string | ((input: Input) => string);
  /** Values that speak for themselves, shown first and without their names. */
  main?: string[];
  /** Values the title already says. */
  inTitle?: string[];
  isCode?: boolean;
}

/** Agents put the name of the server in front, so a tool of someone else cannot pass for one of ecplane's. */
const ECPLANE_TOOL: Record<string, RegExp> = {
  claude: /^mcp__engineer__(icm_\w+)$/,
  codex: /^mcp:engineer\/(icm_\w+)$/,
};
/** Which run the request is about. It is the one on the page, and stays in the exact request. */
const WHERE = ["work_item_id", "run_id", "expected_attempt"];
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;

/** Makes characters visible that could hide or reorder a part of a command. */
export function showHidden(text: string): string {
  return text.replace(HIDDEN, (char) => `⟨U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

const isInput = (value: unknown): value is Input => typeof value === "object" && value !== null && !Array.isArray(value);
const words = (key: string) => (key.charAt(0).toUpperCase() + key.slice(1)).replaceAll("_", " ");

function shown(value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) return value.join(", ") || "none";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** All values: first those that speak for themselves, then the others with their names. */
function describe(input: Input, { main = [], inTitle = [] }: Pick<Action, "main" | "inTitle"> = {}): string[] {
  const isText = (key: string) => typeof input[key] === "string" && input[key] !== "";
  return [
    ...main.filter(isText).map((key) => String(input[key])),
    ...Object.entries(input)
      .filter(([key]) => !(main.includes(key) && isText(key)) && !(inTitle.includes(key) && isText(key)))
      .flatMap(([key, value]) => (Array.isArray(value) && value.some((entry) => typeof entry !== "string")
        ? value.map((entry) => (isInput(entry) ? describe(entry, { main: ["title", "body", "objective"] }).join("\n") : shown(entry)))
        : [`${words(key)}: ${shown(value)}`])),
  ];
}

/** "Create 2 coding tasks", or without a number when the list cannot be read. */
function counted(verb: string, noun: string, list: unknown): string {
  if (!Array.isArray(list) || list.length === 0) return `${verb} ${noun}s`;
  return `${verb} ${list.length} ${noun}${list.length === 1 ? "" : "s"}`;
}
const named = (key: string, text: (name: string) => string, fallback: string) => (input: Input) =>
  (typeof input[key] === "string" && input[key] ? text(input[key]) : fallback);

const ECPLANE_ACTIONS: Record<string, Action> = {
  icm_list_runs: { title: "List the runs of this workspace" },
  icm_get_node_context: {
    title: named("node_id", (step) => `Read the assignment of the step ${step}`, "Read the assignment of a step"),
    inTitle: ["node_id"],
  },
  icm_read_reference: { title: "Read a reference file", main: ["path"] },
  icm_submit_artifact: { title: named("path", (path) => `Save ${path}`, "Save a document"), main: ["content"], inTitle: ["path", "node_id"] },
  icm_update_internal_task: {
    title: named("task_id", (task) => `Change ${task} on the checklist`, "Change the checklist"),
    inTitle: ["task_id", "node_id"],
  },
  icm_create_managed_tasks: { title: ({ tasks }) => counted("Create", "coding task", tasks), inTitle: ["node_id"] },
  icm_update_managed_task: { title: named("task_id", (task) => `Change the task ${task}`, "Change a coding task"), inTitle: ["task_id"] },
  icm_fail_managed_task: { title: named("task_id", (task) => `Give up on the task ${task}`, "Give up on a coding task"), main: ["reason"], inTitle: ["task_id"] },
  icm_request_human_input: { title: "Ask you a question", main: ["question"], inTitle: ["node_id"] },
  icm_complete_node: { title: named("node_id", (step) => `Finish the step ${step}`, "Finish a step"), main: ["summary"], inTitle: ["node_id"] },
  icm_request_revision: {
    title: named("target_node_id", (step) => `Send the work back to the step ${step}`, "Send the work back"),
    main: ["reason"],
    inTitle: ["target_node_id"],
  },
  icm_run_verification: { title: "Run the workspace's check", inTitle: ["node_id"] },
  icm_propose_work_items: { title: ({ items }) => counted("Propose", "work item", items) },
};

const CLAUDE_ACTIONS: Record<string, Action> = {
  Bash: { title: "Run a command", main: ["command"], isCode: true },
  Read: { title: "Read a file", main: ["file_path"], isCode: true },
  Write: { title: "Write a file", main: ["file_path", "content"], isCode: true },
  Edit: { title: "Change a file", main: ["file_path"], isCode: true },
  WebFetch: { title: "Open a web page", main: ["url", "prompt"], isCode: true },
  WebSearch: { title: "Search the web", main: ["query"] },
};

const find = (actions: Record<string, Action>, name: string | undefined): Action | undefined =>
  (name !== undefined && Object.hasOwn(actions, name) ? actions[name] : undefined);

function inWords(action: Action, input: Input, { tool_name: tool, summary }: PendingApproval): PermissionText {
  const sent = Object.fromEntries(Object.entries(input).filter(([key]) => !WHERE.includes(key)));
  const facts = describe(sent, action);
  return {
    title: typeof action.title === "function" ? action.title(sent) : action.title,
    // Without its values, there is only what the agent says about it.
    facts: Object.keys(input).length === 0 ? [summary] : facts,
    isCode: action.isCode ?? false,
    tool,
  };
}

/** Codex says in the summary what it wants, and sends more about its own state than about the request. */
function codexText(approval: PendingApproval, input: Input): PermissionText {
  const { tool_name: tool, summary } = approval;
  const about = (keys: Record<string, string>) =>
    Object.entries(keys).filter(([key]) => input[key] && shown(input[key]) !== summary).map(([key, name]) => `${name}: ${shown(input[key])}`);
  if (tool === "shell") {
    return { title: "Run a command", facts: [summary, ...about({ cwd: "Folder", reason: "Reason" })], isCode: true, tool };
  }
  if (tool === "edit") return { title: "Change files", facts: [summary, ...about({ reason: "Reason" })], isCode: true, tool };
  if (tool === "permissions") {
    return { title: "Get more access", facts: [summary, ...about({ permissions: "Access", cwd: "Folder" })], isCode: true, tool };
  }
  return { title: `Use ${tool}`, facts: [summary], isCode: true, tool };
}

/**
 * Puts a request for permission in words. Only Claude and Codex name the tool that really runs; what
 * other agents send as its name is free text, so it is shown as theirs and never put in ecplane's words.
 */
export function permissionText(approval: PendingApproval, runner: string | undefined): PermissionText {
  const { tool_name: tool, summary } = approval;
  const input = isInput(approval.input) ? approval.input : {};
  const ecplane = find(ECPLANE_ACTIONS, ECPLANE_TOOL[runner ?? ""]?.exec(tool)?.[1]);

  if (runner === "claude") {
    return inWords(ecplane ?? find(CLAUDE_ACTIONS, tool) ?? { title: `Use ${tool}`, isCode: true }, input, approval);
  }
  if (runner === "codex") {
    const meta = isInput(input._meta) ? input._meta : {};
    return ecplane ? inWords(ecplane, isInput(meta.tool_params) ? meta.tool_params : {}, approval) : codexText(approval, input);
  }
  const call = isInput(input.toolCall) ? input.toolCall : {};
  const sent = isInput(call.rawInput) ? describe(call.rawInput) : [];
  return { title: "Use a tool", facts: [summary === tool ? tool : `${tool}\n${summary}`, ...sent], isCode: true, tool };
}
