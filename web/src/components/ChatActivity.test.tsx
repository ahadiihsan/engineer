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
  type ActivityRow,
} from "../utils/chatActivity";
import type { ChatServerEvent } from "../generated/chat";
import type { ChatAttachmentRef, ChatBlock, ChatMessage } from "../types";

afterEach(cleanup);

const row = (id: string, title: string, status: string, detail: string): ActivityRow => ({
  id, title, status, detail, started_at: null, completed_at: null,
});

const agents: Activity = {
  kind: "agents",
  title: "Agents",
  revision: 1,
  status: "",
  detail: "",
  rows: [
    row("a", "Explorer", "completed", "Inspected the routes"),
    row("b", "Reviewer", "running", ""),
    row("attempt:3", "spawnAgent", "failed", "Missing thread"),
  ],
};

function update(activity: Activity): ChatServerEvent & { type: "activity_updated" } {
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
    const next = reduceActivity(first, { type: "tool_call", call_id: "x", name: "test", input: {} });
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
    const image: ChatAttachmentRef = {
      id: "i", filename: "image.png", mime_type: "image/png", is_image: true, url: "/i", path: "",
    };
    const done: ChatBlock & { type: "tool_result" } = {
      type: "tool_result", call_id: "x", name: "cmd", output: "final", is_error: false, images: [image],
    };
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
  it("keeps narration visible between independent runs of tools and reasoning", () => {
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
      ["c2", { type: "tool_result", call_id: "c2", name: "Bash", output: "err", is_error: true, images: [] }],
    ]);

    const entries = buildChatEntries(messages, results);
    expect(entries).toMatchObject([
      { kind: "message", msg: messages[0] },
      { kind: "work_group", toolCount: 1, failedCount: 0, durationSeconds: 12, isLive: false },
      { kind: "message", msg: messages[2] },
      {
        kind: "work_group", toolCount: 1, failedCount: 1, durationSeconds: 18, isLive: false,
        items: [{ block: { type: "reasoning" } }, { block: { type: "tool_call" } }],
      },
      { kind: "message", msg: messages[5] },
    ]);
  });

  it("keeps the whole reply visible when Codex appends a diagnostic", () => {
    const notice: Activity = {
      kind: "notice", title: "Codex diagnostic", status: "warning", detail: "Log", rows: [], revision: 1,
    };
    const blocks: ChatBlock[] = [
      { type: "text", text: "Checking the brief." },
      { type: "tool_call", call_id: "submit", name: "submit_stage_artifact", input: {} },
      { type: "text", text: "Generated spec.md." },
      { type: "activity", activity: { ...notice, kind: "turn", status: "completed" } },
      { type: "text", text: "Awaiting approval." },
      { type: "activity", activity: notice },
    ];
    const messages: ChatMessage[] = blocks.map((block, i) => ({
      id: String(i), role: "assistant", created_at: "", blocks: [block],
    }));
    const entries = buildChatEntries(messages, new Map());
    expect(entries).toMatchObject([
      { kind: "message", block: blocks[0] },
      { kind: "work_group", toolCount: 1, items: [{ block: blocks[1] }] },
      { kind: "message", block: blocks[2] },
      { kind: "message", block: blocks[3] },
      { kind: "message", block: blocks[4] },
      { kind: "message", block: blocks[5] },
    ]);
  });

  it("keeps batched narration visible and folds only the live tool run", () => {
    const entries = buildChatEntries([{
      id: "one", role: "assistant", created_at: "",
      blocks: [
        { type: "text", text: "Reading the file." },
        { type: "tool_call", call_id: "read", name: "Read", input: {} },
        { type: "tool_call", call_id: "search", name: "Search", input: {} },
      ],
    }], new Map(), { activeTurn: true });
    expect(entries).toMatchObject([
      { kind: "message", block: { type: "text", text: "Reading the file." } },
      { kind: "work_group", isLive: true, toolCount: 2 },
    ]);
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
    expect(formatWorkGroupLabel({ durationSeconds: 12, toolCount: 1, isLive: false })).toBe("1 tool call · 12s");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 5, isLive: false })).toBe("5 tool calls");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 3, isLive: true })).toBe("Working · 3 tool calls");
    expect(formatWorkGroupLabel({ durationSeconds: null, toolCount: 0, isLive: false })).toBe("Thought process");
  });
});
