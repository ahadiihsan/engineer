import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatActivity } from "./ChatActivity";
import { transcriptActivity, reduceActivity, type Activity } from "../utils/chatActivity";
import type { ChatMessage } from "../types";

afterEach(cleanup);

const agents: Activity = {
  kind: "agents",
  title: "Agents",
  revision: 1,
  status: "",
  detail: "",
  rows: [
    { id: "a", title: "Explorer", status: "completed", detail: "Inspected the routes" },
    { id: "b", title: "Reviewer", status: "running", detail: "" },
    { id: "attempt:3", title: "spawnAgent", status: "failed", detail: "Missing thread" },
  ],
};

function update(activity: Activity) {
  return {
    type: "activity_updated",
    message: { id: "group", role: "assistant", created_at: "", blocks: [{ type: "activity", activity }] },
  };
}

describe("chat activity", () => {
  it("distinguishes failed attempts and keeps the group expanded across updates", () => {
    const view = render(<ChatActivity activity={agents} />);
    expect(view.getByText("2 agents")).toBeTruthy();
    expect(view.getByText(/1 failed request/)).toBeTruthy();
    fireEvent.click(view.getByText("2 agents"));
    fireEvent.click(view.getByText("Start agent"));
    view.rerender(<ChatActivity activity={{ ...agents, revision: 2 }} />);
    expect(view.getByText("Missing thread").closest("details")?.open).toBe(true);
    expect(view.getByText("2 agents").closest("details")?.open).toBe(true);
  });
  it("ignores duplicate and out-of-order snapshots without moving the activity", () => {
    const first = reduceActivity([], update(agents));
    const next = reduceActivity(first, { type: "tool_call", call_id: "x", name: "test" });
    const current = reduceActivity(next, update({ ...agents, revision: 2 }));
    expect(reduceActivity(current, update(agents))).toBe(current);
    expect(current.map((m) => m.id)).toEqual(["group", "tool-x"]);
    expect(reduceActivity(current, update({ ...agents, revision: 2 }))).toBe(current);
  });
  it("replaces progress with final output and preserves legacy calls and attachments", () => {
    const legacy: ChatMessage = {
      id: "tool-x",
      role: "assistant",
      created_at: "",
      blocks: [{ type: "tool_call", call_id: "x", name: "cmd", input: null }],
    };
    const live = reduceActivity(
      [legacy],
      update({ ...agents, kind: "progress", title: "x", rows: [], detail: "partial" }),
    );
    const done = { type: "tool_result", call_id: "x", output: "final", images: [{ filename: "image.png" }] };
    const result = reduceActivity(reduceActivity(live, done), done);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(legacy);
    expect(result[1].blocks[0]).toMatchObject({ output: "final", images: done.images });
  });
});

it("keeps a live patch until the matching Git summary arrives", () => {
  const live = reduceActivity([], update({ ...agents, kind: "diff", detail: "+Hello", rows: [] }));
  expect(transcriptActivity(live).visible).toHaveLength(1);
  const summary: ChatMessage = {
    role: "assistant",
    id: "summary",
    created_at: "",
    blocks: [{ type: "file_changes", files_changed: 1, total_additions: 1, total_deletions: 0, files: [] }],
  };
  const done = transcriptActivity([...live, summary]);
  expect(done.visible).toEqual([summary]);
  expect(done.patches.get("summary")).toBe("+Hello");
  expect(
    transcriptActivity([...live, { role: "user", id: "next", created_at: "", blocks: [] }, summary]).patches
      .size,
  ).toBe(0);
});
