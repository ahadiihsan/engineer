// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NodeDef, NodeExecution, RunDetailDto } from "../../types";
import { StepView } from "./StepView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("does not approve where the submitted documents are not shown", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  const node = {
    id: "draft",
    name: "Draft",
    kind: { type: "task" },
    participant: { kind: "human", role: "pm" },
    profile: "cognitive",
    context: { policy_refs: [] },
    outputs: [],
    assignee: "sam",
    governance: { approval_required: true, approver_roles: ["pm"], allow_unlisted_ancestor_revision: false },
  } as unknown as NodeDef;
  const execution = {
    node_id: "draft",
    attempt: 1,
    epoch: 1,
    status: "awaiting_approval",
    internal_tasks: [],
    approvals: [],
    result: { outcome: "done", summary: "", data: {}, candidate_digest: "d1" },
  } as unknown as NodeExecution;
  const run = {
    id: "run-1",
    work_item_id: "wi-1",
    workflow_scope: "global",
    workflow_version: 1,
    executions: [execution],
    pinned_policies: {},
    context_drift: {},
    workflow: { nodes: [node], edges: [] },
  } as unknown as RunDetailDto;

  render(
    <StepView layout="panel" workspaceId="demo" run={run} node={node} execution={execution}
      actors={[{ id: "sam", name: "Sam", description: "", roles: ["developer"] }]}
      refresh={async () => {}} onClose={() => {}} />,
  );

  fireEvent.click(await screen.findByRole("tab", { name: "Actions and approval" }));
  await screen.findByText(/Approve this step from its stage page/);
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // Sam is known, but does not hold the only role that may decide.
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Reject" }).disabled).toBe(true);
});
