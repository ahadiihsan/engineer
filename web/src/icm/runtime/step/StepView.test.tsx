// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActorProfile, NodeDef, NodeExecution, RunDetailDto } from "../../types";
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

  fireEvent.change(screen.getByLabelText("Actor ID"), { target: { value: "alex" } });
  expect(button("Approve").disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Local role/ }));
  fireEvent.click(await screen.findByRole("option", { name: "pm" }));
  await waitFor(() => expect(button("Approve").disabled).toBe(false));
  fireEvent.click(button("Approve"));

  await waitFor(() => expect(approvals).toHaveLength(1));
  expect(approvals[0]).toMatchObject({ actor_id: "alex", actor_role: "pm" });
  await waitFor(() => expect(localStorage.getItem("engineer.icm.defaultActor.demo")).toBe("alex"));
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
