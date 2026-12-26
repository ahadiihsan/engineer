// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActorProfile, ManagedTask, NodeDef, NodeExecution, RunDetailDto } from "../../types";
import { approverRole } from "../runActions";
import type { StepDraft } from "./drafts";
import { StepView } from "./StepView";
import type { StepInput } from "./useStep";

const DOC = "spec.md";

/** The page with a place to keep its unsaved text, as the work item window gives it. */
function Page(props: StepInput) {
  const [draft, setDraft] = useState<StepDraft | undefined>();
  return <StepView layout="page" {...props} draft={draft} onDraftChange={setDraft} />;
}

const node = {
  id: "draft",
  name: "Draft",
  description: "",
  kind: { type: "task" },
  participant: { kind: "human", role: "pm" },
  outputs: [{ path: DOC, required: true, non_empty: true, description: "" }],
  governance: { approval_required: true, approver_roles: ["pm", "lead"], allow_unlisted_ancestor_revision: false },
} as unknown as NodeDef;

function executionWith(status: string, digest?: string) {
  return {
    node_id: "draft",
    attempt: 1,
    status,
    internal_tasks: [],
    approvals: [],
    result: digest ? { candidate_digest: digest } : null,
  } as unknown as NodeExecution;
}

function runWith(execution: NodeExecution) {
  return {
    id: "run-1",
    work_item_id: "wi-1",
    executions: [execution],
    workflow: { nodes: [node], edges: [] },
    execution_state: { trunks: {}, tasks: {} },
  } as unknown as RunDetailDto;
}

let digest: string | null;
let artifacts: string[];
let loadDocument: () => Promise<Response>;
let approvals: unknown[];
let submissions: unknown[];
let revisions: unknown[];
let submissionChanged: boolean;

beforeEach(() => {
  digest = "d1";
  artifacts = [DOC];
  loadDocument = async () => new Response("Version one");
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  approvals = [];
  submissions = [];
  revisions = [];
  submissionChanged = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/context")) {
      return Response.json({ node_id: "draft", attempt: 1, artifacts, candidate_digest: digest, submission_changed: submissionChanged, decisions: "" });
    }
    if (url.includes("/artifacts/")) return loadDocument();
    if (url.includes("/approve")) {
      approvals.push(JSON.parse(String(init?.body)));
      return Response.json({});
    }
    if (url.includes("/start")) return Response.json({});
    if (url.includes("/sessions")) return Response.json([]);
    if (url.includes("/complete")) {
      submissions.push(JSON.parse(String(init?.body)));
      return Response.json({});
    }
    if (url.includes("/revision")) {
      revisions.push(JSON.parse(String(init?.body)));
      return Response.json({});
    }
    throw new Error(`unexpected request: ${url}`);
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function view(execution: NodeExecution, actors: ActorProfile[] = []) {
  return (
    <Page
      workspaceId="demo"
      run={runWith(execution)}
      node={node}
      execution={execution}
      actors={actors}
      refresh={async () => {}}
    />
  );
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const knownApprover: ActorProfile[] = [{ id: "sam", name: "Sam", description: "", roles: ["lead"] }];

it("only approves the version of the document on screen", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  const { rerender } = render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await screen.findByText("Version one");
  await waitFor(() => expect(button("Approve").disabled).toBe(false));

  // The step is submitted again with new text while the page stays open.
  digest = "d2";
  let deliver = (_response: Response) => {};
  loadDocument = () => new Promise((resolve) => { deliver = resolve; });
  rerender(view(executionWith("awaiting_approval", "d2"), knownApprover));
  expect(button("Approve").disabled).toBe(true);

  await waitFor(() => {
    deliver(new Response("Version two"));
    expect(screen.queryByText("Version two")).not.toBeNull();
  });
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
  fireEvent.click(button("Approve"));
  await waitFor(() => expect(approvals).toHaveLength(1));
  expect(approvals[0]).toMatchObject({ expected_candidate_digest: "d2", actor_id: "sam", actor_role: "lead" });
});

it("opens every submitted document and reopens them for a new version", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  artifacts = [DOC, "risks.md"];
  const { rerender } = render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await waitFor(() => expect(screen.getAllByText("Version one")).toHaveLength(2));

  fireEvent.click(button("risks.md"));
  expect(screen.getAllByText("Version one")).toHaveLength(1);
  expect(button("Approve").disabled).toBe(false);

  digest = "d2";
  loadDocument = async () => new Response("Version two");
  rerender(view(executionWith("awaiting_approval", "d2"), knownApprover));
  expect(button("Approve").disabled).toBe(true);
  await waitFor(() => expect(screen.getAllByText("Version two")).toHaveLength(2));
});

it("keeps an open draft but blocks approval while it hides the submitted text", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  digest = null;
  const { rerender } = render(view(executionWith("running"), knownApprover));
  await screen.findByText("Version one");
  fireEvent.click(button("Edit"));

  digest = "d1";
  rerender(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await screen.findByText(/Switch the open editor to Preview/);
  expect(button("Approve").disabled).toBe(true);

  fireEvent.click(button(`Preview ${DOC}`));
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
  expect(screen.queryByText("Version one")).not.toBeNull();
});

it("shows a failed load and blocks approval until it succeeds", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  loadDocument = async () => Response.json({ error: "disk unavailable" }, { status: 500 });
  render(view(executionWith("awaiting_approval", "d1"), knownApprover));

  await screen.findByText(/disk unavailable/);
  expect(button("Approve").disabled).toBe(true);
});

it("does not offer to edit a document that failed to load", async () => {
  digest = null;
  loadDocument = async () => Response.json({ error: "disk unavailable" }, { status: 500 });
  render(view(executionWith("running")));

  await screen.findByText(/disk unavailable/);
  expect(button("Edit").disabled).toBe(true);
});

it("asks who is approving instead of picking someone", async () => {
  render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await screen.findByText("Version one");
  expect(button("Approve").disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "alex" } });
  expect(button("Approve").disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Your role/ }));
  fireEvent.click(await screen.findByRole("option", { name: "pm" }));
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
  fireEvent.click(button("Approve"));

  await waitFor(() => expect(approvals).toHaveLength(1));
  expect(approvals[0]).toMatchObject({ actor_id: "alex", actor_role: "pm" });
  await waitFor(() => expect(localStorage.getItem("engineer.icm.defaultActor.demo")).toBe("alex"));

  // Next time the same person is known by name and role, and can change both.
  cleanup();
  render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await screen.findByText(/Recorded as alex \(pm\)/);
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
});

it("shows the role that follows from who it is, before it is recorded", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  expect(screen.getByRole("button", { name: /Your role/ }).textContent).toContain("lead");
});

it("leads on from a finished step to where the work is now", async () => {
  const next = { ...node, id: "build", name: "Build" };
  const done = executionWith("completed");
  const run = {
    ...runWith(done),
    executions: [done, { ...executionWith("ready"), node_id: "build" }],
    workflow: { nodes: [node, next], edges: [{ id: "e", from: "draft", to: "build", kind: "forward" }] },
  } as unknown as RunDetailDto;
  const opened = vi.fn();
  const props = { layout: "page" as const, workspaceId: "demo", node, execution: done, actors: [], refresh: async () => {}, draft: undefined, onDraftChange: () => {} } satisfies Partial<Parameters<typeof StepView>[0]>;
  const { rerender } = render(<StepView {...props} run={run} onOpenStep={opened} />);
  fireEvent.click(await screen.findByRole("button", { name: "Go to Build" }));
  expect(opened).toHaveBeenCalledWith("build");

  rerender(<StepView {...props} run={runWith(done)} onOpenStep={opened} />);
  expect(screen.queryByRole("button", { name: /Go to|Integrate/ })).toBeNull();

  // The last step is done, and the merged code is not where it belongs yet.
  const trunks = { app: { repo: "app", base_branch: "main", trunk_branch: "t", merged_tasks: ["t-1"], integrated: false } };
  const over = { ...runWith(done), status: "completed", execution_state: { active: false, tasks: {}, trunks } } as RunDetailDto;
  const openedTasks = vi.fn();
  rerender(<StepView {...props} run={over} onOpenStep={opened} onOpenTasks={openedTasks} />);
  fireEvent.click(screen.getByRole("button", { name: "Integrate the code" }));
  expect(openedTasks).toHaveBeenCalledOnce();
});

it("offers to reopen a finished step only until the workflow has ended", async () => {
  const finished = executionWith("completed", "d1");
  const end = { id: "end", name: "End", kind: { type: "end" } } as unknown as NodeDef;
  const pageAt = (endStatus: string) => {
    const run = {
      ...runWith(finished),
      executions: [finished, { ...finished, node_id: "end", status: endStatus }],
      workflow: { nodes: [node, end], edges: [{ id: "e", from: "draft", to: "end", kind: "forward" }] },
    } as unknown as RunDetailDto;
    return <Page workspaceId="demo" run={run} node={node} execution={finished} actors={[]} refresh={async () => {}} />;
  };
  const { rerender } = render(pageAt("pending"));
  await screen.findByText("Version one");
  expect(button("Reopen step")).not.toBeNull();

  rerender(pageAt("completed"));
  expect(screen.queryByRole("button", { name: /Reopen/ })).toBeNull();
  expect(screen.queryByText("The workflow has ended, so this step stays as it is.")).not.toBeNull();
});

it("does not carry a role over to a step that does not accept it", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  localStorage.setItem("engineer.icm.defaultActorRole.demo", "designer");
  render(view(executionWith("awaiting_approval", "d1"), knownApprover));
  await screen.findByText(/Recorded as sam \(lead\)/);
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
});

it("tells who writes an empty document, and opens the agent's session once the step runs", async () => {
  artifacts = [];
  digest = null;
  const agentNode = { ...node, participant: { kind: "agent", runner: "claude" } } as unknown as NodeDef;
  const opened: string[] = [];
  const page = (status: string) => (
    <StepView
      layout="page" workspaceId="demo" run={runWith(executionWith(status))} node={agentNode} execution={executionWith(status)}
      actors={[]} refresh={async () => {}} draft={undefined} onDraftChange={() => {}} onOpenAgent={() => opened.push("agent")}
    />
  );
  const { rerender } = render(page("ready"));
  await screen.findByText(/The agent writes this document/);
  expect(screen.getAllByRole("button", { name: "Start step" })).toHaveLength(1);
  fireEvent.click(button("Start step"));
  await waitFor(() => expect(opened).toEqual(["agent"]));

  rerender(page("running"));
  await screen.findByText(/The agent writes this document/);
  expect(screen.queryByText(/Write it here/)).toBeNull();
});

it("leads from a coding step to its tasks", async () => {
  artifacts = [];
  const coding = {
    ...node, id: "draft", name: "Build", outputs: [], profile: "execution", participant: { kind: "agent", runner: "claude" },
    task_policy: { managed_tasks: { completion_rule: { mode: "all_done" } } },
  } as unknown as NodeDef;
  const execution = executionWith("running");
  const run = { ...runWith(execution), workflow: { nodes: [coding], edges: [] } } as unknown as RunDetailDto;
  const task = (id: string, status: string) =>
    ({ meta: { id, title: id, status, origin_node_id: "draft", executor_node_id: "draft" }, body: "" }) as unknown as ManagedTask;
  const opened: string[] = [];
  render(
    <StepView
      layout="page" workspaceId="demo" run={run} node={coding} execution={execution} actors={[]} refresh={async () => {}}
      tasks={[task("a", "done"), task("b", "open")]} onOpenTasks={() => opened.push("tasks")}
      draft={undefined} onDraftChange={() => {}} onOpenAgent={() => {}}
    />,
  );
  expect(screen.queryByText("1 of 2 coding tasks merged")).not.toBeNull();
  expect(screen.queryByText("No document to hand in")).toBeNull();
  fireEvent.click(button("Open tasks"));
  expect(opened).toEqual(["tasks"]);
});

it("derives the approver role only when it is certain", () => {
  const sam = knownApprover[0];
  expect(approverRole("", sam, ["pm", "lead"])).toBe("lead");
  expect(approverRole("", sam, ["pm"])).toBe("");
  expect(approverRole("", undefined, ["pm"])).toBe("pm");
  expect(approverRole("", undefined, ["pm", "lead"])).toBe("");
  expect(approverRole("developer", sam, ["lead"])).toBe("");
});

it("offers to submit again when a document changed during approval", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  submissionChanged = true;
  const execution = executionWith("awaiting_approval", "d1");
  const submitted = { ...execution, result: { ...execution.result, outcome: "ready", data: { size: 2 }, summary: "First draft" } };
  render(view(submitted as NodeExecution, knownApprover));

  await screen.findByText(/changed after it was submitted/);
  expect(button("Approve").disabled).toBe(true);
  expect(button("Reject").disabled).toBe(false);
  fireEvent.click(button("Submit again"));
  await waitFor(() => expect(submissions).toHaveLength(1));
  expect(submissions[0]).toMatchObject({ expected_attempt: 1, outcome: "ready", data: { size: 2 }, summary: "First draft" });
});

/** The same step, with an earlier one it may be sent back to. */
function revisable(execution: NodeExecution) {
  const run = runWith(execution);
  const edges = [{ from: "draft", to: "brief", kind: "revision" }];
  const nodes = [{ ...node, id: "brief", name: "Brief" }, node];
  return (
    <Page workspaceId="demo" node={node} execution={execution} actors={knownApprover}
      run={{ ...run, workflow: { ...run.workflow, nodes, edges } } as unknown as RunDetailDto} refresh={async () => {}} />
  );
}

async function sendBack(reason: string) {
  fireEvent.click(button("Send back"));
  fireEvent.change(await screen.findByLabelText("What needs to change?"), { target: { value: reason } });
  const confirm = screen.getAllByRole<HTMLButtonElement>("button", { name: "Send back" }).at(-1)!;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
}

it("records sending a submission back as a decision, with the comment and role", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  render(revisable(executionWith("awaiting_approval", "d1")));
  await screen.findByText("Version one");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Close, but not yet" } });
  await sendBack("Scope is unclear");

  await waitFor(() => expect(approvals).toHaveLength(1));
  expect(approvals[0]).toMatchObject({
    expected_candidate_digest: "d1",
    actor_id: "sam",
    actor_role: "lead",
    comment: "Close, but not yet",
    decision: { decision: "revision_requested", target_node_id: "brief", reason: "Scope is unclear" },
  });
  expect(revisions).toEqual([]);
});

it("requests a plain revision when nothing is awaiting approval", async () => {
  localStorage.setItem("engineer.icm.defaultActor.demo", "sam");
  digest = null;
  render(revisable(executionWith("running")));
  await screen.findByText("Version one");
  await sendBack("Scope is unclear");
  await waitFor(() => expect(revisions).toHaveLength(1));
  expect(revisions[0]).toMatchObject({ target_node_id: "brief", reason: "Scope is unclear", actor_id: "sam" });
  expect(approvals).toEqual([]);
});
