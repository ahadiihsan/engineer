// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkItemDetail } from "./WorkItemDetail";

vi.mock("../../../components/MarkdownEditor", () => ({
  MarkdownEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    <textarea aria-label="Editor" value={value} onChange={(event) => onChange(event.target.value)} />,
}));
vi.mock("../RunGraphCanvas", () => ({ NodeStatus: () => null, RunGraphCanvas: () => null }));

const node = (id: string, name: string) => ({
  id, name, description: "", kind: { type: "task" }, participant: { kind: "human" }, profile: "cognitive",
  outputs: [{ path: `${id}.md`, required: true, non_empty: true, description: "" }],
  governance: { approval_required: false, approver_roles: [], allow_unlisted_ancestor_revision: false },
  context: { policy_refs: [] }, task_policy: {},
});
const execution = (node_id: string, attempt: number, status: string) => ({
  node_id, attempt, epoch: 1, status, internal_tasks: [], approvals: [], result: null,
});

let executions: ReturnType<typeof execution>[];
let files: Record<string, string>;
let posts: string[];
let startStatus: number;

const run = () => ({
  id: "run-1", work_item_id: "wi-1", status: "running", updated_at: "2026-01-01T00:00:00Z",
  workflow_id: "wf", workflow_scope: "global", workflow_version: 1, pinned_policies: {}, context_drift: {},
  work_item: { id: "wi-1", title: "Item", objective: "", tags: [] },
  workflow: {
    id: "wf", name: "Flow", nodes: [node("draft", "Draft"), node("plan", "Plan")],
    edges: [{ id: "e", from: "draft", to: "plan", kind: "forward" }],
  },
  executions, reconciliation_items: [], execution_state: { active: false, tasks: {}, trunks: {} },
});

beforeEach(() => {
  executions = [execution("draft", 1, "running"), execution("plan", 1, "running")];
  files = { "draft/1/draft.md": "Saved draft", "plan/1/plan.md": "Saved plan" };
  posts = [];
  startStatus = 200;
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, "http://x");
    const method = init?.method ?? "GET";
    const id = /nodes\/([^/]+)/.exec(pathname)?.[1] ?? "";
    const attempt = searchParams.get("attempt");
    if (method !== "GET") posts.push(`${method} ${pathname.split("/nodes/")[1]} ${init?.body ?? ""}`);
    if (pathname.endsWith("/context")) {
      const artifacts = Object.keys(files).filter((key) => key.startsWith(`${id}/${attempt}/`)).map((key) => key.split("/")[2]);
      return Response.json({ node_id: id, attempt: Number(attempt), artifacts, candidate_digest: null, submission_changed: false, decisions: "" });
    }
    if (pathname.includes("/artifacts/")) {
      const key = `${id}/${attempt}/${pathname.split("/artifacts/")[1]}`;
      return new Response(files[key] ?? "");
    }
    if (pathname.endsWith("/reopen")) {
      executions = [execution("draft", 1, "superseded"), execution("draft", 2, "ready"), execution("plan", 1, "pending")];
      return Response.json(run());
    }
    if (pathname.endsWith("/start")) {
      if (startStatus !== 200) return Response.json({ error: "context unavailable" }, { status: startStatus });
      executions = [execution("draft", 1, "superseded"), execution("draft", 2, "running"), execution("plan", 1, "pending")];
      return Response.json(run());
    }
    if (pathname.endsWith("/tasks") || pathname.endsWith("/sessions")) return Response.json([]);
    return Response.json(run());
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const show = () => render(
  <WorkItemDetail workspaceId="demo" itemId="wi-1" runId="run-1" change={0} actors={[]} onClose={() => {}} />,
);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const editor = () => screen.getByLabelText<HTMLTextAreaElement>("Editor");
const write = (value: string) => fireEvent.change(editor(), { target: { value } });

it("keeps unsaved text while another step is looked at", async () => {
  show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");

  press(/Plan/);
  await screen.findByText("Saved plan");
  press(/Draft/);
  await waitFor(() => expect(editor().value).toBe("Half a thought"));
});

it("shows the saved text in Preview and offers the unsaved text again on Edit", async () => {
  show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");
  press("Preview draft.md");
  await screen.findByText("Saved draft");
  press("Edit");
  expect(editor().value).toBe("Half a thought");
});

it("drops the unsaved text on Cancel", async () => {
  show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");
  press("Cancel");
  press("Edit");
  expect(editor().value).toBe("Saved draft");
});

it("does not offer an old draft over a document that has changed since", async () => {
  const { rerender } = show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");
  press("Preview draft.md");

  files["draft/1/draft.md"] = "Newer text";
  rerender(<WorkItemDetail workspaceId="demo" itemId="wi-1" runId="run-1" change={1} actors={[]} onClose={() => {}} />);
  await screen.findByText("Newer text");
  press("Edit");
  expect(editor().value).toBe("Newer text");
});

it("shows the newer text when the document changed while another step was open", async () => {
  show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");
  press(/Plan/);
  await screen.findByText("Saved plan");

  files["draft/1/draft.md"] = "Written by the agent";
  press(/Draft/);
  await screen.findByText("Written by the agent");
  expect(screen.queryByLabelText("Editor")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

it("keeps the editor open when the document changes while it is being written in", async () => {
  const { rerender } = show();
  await screen.findByText("Saved draft");
  press("Edit");
  write("Half a thought");
  files["draft/1/draft.md"] = "Written by the agent";
  rerender(<WorkItemDetail workspaceId="demo" itemId="wi-1" runId="run-1" change={1} actors={[]} onClose={() => {}} />);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(editor().value).toBe("Half a thought");
});

function finishDraft() {
  executions = [execution("draft", 1, "completed"), execution("plan", 1, "pending")];
}

it("reopens a finished step with its text in the editor, ready to save", async () => {
  finishDraft();
  show();
  fireEvent.click((await screen.findAllByRole("button", { name: /Draft/ }))[0]);
  await screen.findByText("Saved draft");
  press("Reopen & edit");

  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).not.toBeNull());
  expect(editor().value).toBe("Saved draft");
  write("Better text");
  press("Save");
  await waitFor(() => expect(posts.some((post) => post.startsWith("PUT"))).toBe(true));
  expect(posts.map((post) => post.split(" ").slice(0, 2).join(" "))).toEqual([
    "POST draft/reopen", "POST draft/start", "PUT draft/artifacts/draft.md",
  ]);
  expect(posts[1]).toContain('"expected_attempt":2');
});

it("keeps the text when the reopened step cannot be started yet", async () => {
  finishDraft();
  startStatus = 500;
  show();
  fireEvent.click((await screen.findAllByRole("button", { name: /Draft/ }))[0]);
  await screen.findByText("Saved draft");
  press("Reopen & edit");
  // Nothing can be saved to a step that has not started, so the editor waits until it has.
  const [start] = await screen.findAllByRole("button", { name: "Start step" });
  expect(screen.queryByLabelText("Editor")).toBeNull();

  startStatus = 200;
  fireEvent.click(start);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Write" })).not.toBeNull());
  press("Write");
  expect(editor().value).toBe("Saved draft");
});
