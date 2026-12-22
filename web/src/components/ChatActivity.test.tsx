import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatActivity } from "./ChatActivity";
import {
  buildChatEntries,
  formatWorkDuration,
  formatWorkGroupLabel,
  transcriptActivity,
  reduceActivity,
  type Activity,
} from "../utils/chatActivity";
import type { ChatBlock, ChatMessage } from "../types";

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

describe("buildChatEntries", () => {
  it("groups tool calls, reasoning, and intermediate narration into one collapsible work_group before final text", () => {
    const messages: ChatMessage[] = [
      {
        id: "u1",
        role: "user",
        created_at: "2026-12-22 10:00:00",
        blocks: [{ type: "text", text: "Generate the specification." }],
      },
      {
        id: "t1",
        role: "assistant",
        created_at: "2026-12-22 10:00:05",
        blocks: [{ type: "tool_call", call_id: "c1", name: "Read", input: { file: "brief.md" } }],
      },
      {
        id: "m1",
        role: "assistant",
        created_at: "2026-12-22 10:00:12",
        blocks: [{ type: "text", text: "Checking the refund code next." }],
      },
      {
        id: "r1",
        role: "assistant",
        created_at: "2026-12-22 10:00:20",
        blocks: [{ type: "reasoning", text: "Need to verify handler pattern" }],
      },
      {
        id: "t2",
        role: "assistant",
        created_at: "2026-12-22 10:00:25",
        blocks: [{ type: "tool_call", call_id: "c2", name: "Bash", input: { cmd: "grep foo" } }],
      },
      {
        id: "final",
        role: "assistant",
        created_at: "2026-12-22 10:00:30",
        blocks: [{ type: "text", text: "Here is the final specification." }],
      },
    ];
    const results = new Map<string, Extract<ChatBlock, { type: "tool_result" }>>([
      ["c2", { type: "tool_result", call_id: "c2", name: "Bash", output: "err", is_error: true }],
    ]);

    const entries = buildChatEntries(messages, results);
    expect(entries).toHaveLength(3);
    expect(entries[0].kind).toBe("message");
    expect(entries[1]).toMatchObject({
      kind: "work_group",
      toolCount: 2,
      failedCount: 1,
      hasReasoning: true,
      durationSeconds: 30,
      isLive: false,
    });
    if (entries[1].kind === "work_group") {
      expect(entries[1].items.map((item) => item.block.type)).toEqual([
        "tool_call",
        "text",
        "reasoning",
        "tool_call",
      ]);
      expect(formatWorkGroupLabel(entries[1])).toBe("Worked for 30s");
    }
    expect(entries[2]).toMatchObject({
      kind: "message",
      block: { type: "text", text: "Here is the final specification." },
    });
  });

  it("keeps plain text replies, questions, file_changes, and custom tool cards outside work_group", () => {
    const messages: ChatMessage[] = [
      {
        id: "plain",
        role: "assistant",
        created_at: "2026-12-22 10:00:00",
        blocks: [{ type: "text", text: "Just a reply." }],
      },
      {
        id: "u2",
        role: "user",
        created_at: "2026-12-22 10:01:00",
        blocks: [{ type: "text", text: "Switch branch" }],
      },
      {
        id: "t1",
        role: "assistant",
        created_at: "",
        blocks: [{ type: "tool_call", call_id: "c1", name: "Read", input: null }],
      },
      {
        id: "custom",
        role: "assistant",
        created_at: "",
        blocks: [{ type: "tool_call", call_id: "c2", name: "propose_branch_switch", input: {} }],
      },
      {
        id: "changes",
        role: "assistant",
        created_at: "",
        blocks: [{ type: "file_changes", files_changed: 1, total_additions: 2, total_deletions: 1, files: [] }],
      },
    ];

    const entries = buildChatEntries(messages, new Map(), {
      hasCustomToolCall: (block) => block.name === "propose_branch_switch",
    });
    expect(entries.map((e) => e.kind)).toEqual(["message", "message", "work_group", "message", "message"]);
  });

  it("formats durations and fallback labels cleanly", () => {
    expect(formatWorkDuration(30)).toBe("30s");
    expect(formatWorkDuration(214)).toBe("3m 34s");
    expect(formatWorkDuration(120)).toBe("2m");
    expect(formatWorkDuration(3900)).toBe("1h 5m");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 5, hasReasoning: false, isLive: false })).toBe("5 steps");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 3, hasReasoning: true, isLive: true })).toBe("Working · 3 steps");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 0, hasReasoning: true, isLive: false })).toBe("Thought process");
  });
});
