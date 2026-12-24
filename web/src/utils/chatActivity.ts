import type { ChatAttachmentRef, ChatBlock, ChatMessage } from "../types";

export interface ActivityRow {
  id: string;
  title: string;
  status: string;
  detail: string;
  started_at?: number | null;
  completed_at?: number | null;
}

export interface Activity {
  kind: "turn" | "notice" | "review" | "agents" | "plan" | "diff" | "progress";
  title: string;
  status: string;
  detail: string;
  rows: ActivityRow[];
  revision: number;
}

// Both chat surfaces consume the same stream. Keep the original position when
// the server sends a newer revision or replays an event after a snapshot.
export function reduceActivity(messages: ChatMessage[], event: Record<string, unknown>): ChatMessage[] {
  let next: ChatMessage;
  if (event.type === "activity_updated") {
    next = event.message as ChatMessage;
    if (next?.blocks?.[0]?.type !== "activity") return messages;
  } else {
    if (typeof event.call_id !== "string") return messages;
    const call_id = event.call_id;
    const name = typeof event.name === "string" ? event.name : "tool";
    const result = event.type === "tool_result";
    next = {
      id: (result ? "toolres-" : "tool-") + call_id,
      role: "assistant",
      created_at: "",
      blocks: [
        result
          ? {
              type: "tool_result",
              call_id,
              name,
              output: typeof event.output === "string" ? event.output : "",
              is_error: Boolean(event.is_error),
              images: Array.isArray(event.images) ? (event.images as ChatAttachmentRef[]) : [],
            }
          : {
              type: "tool_call",
              call_id,
              name,
              input: event.input,
              mcp_server: typeof event.mcp_server === "string" ? event.mcp_server : undefined,
            },
      ],
    };
    if (result)
      messages = messages.filter((m) => {
        const b = m.blocks[0];
        return !(b?.type === "activity" && b.activity.kind === "progress" && b.activity.title === call_id);
      });
  }
  const index = messages.findIndex((m) => m.id === next.id);
  if (index === -1) return [...messages, next];
  const old = messages[index].blocks[0],
    incoming = next.blocks[0];
  if (
    old.type === "activity" &&
    incoming.type === "activity" &&
    old.activity.revision >= incoming.activity.revision
  )
    return messages;
  const updated = messages.slice();
  updated[index] = next;
  return updated;
}

// Keep the provider's live patch available inside the final Git summary.
// A new user message or runner switch starts a fresh scope.
export function transcriptActivity(messages: ChatMessage[]) {
  const progress = new Map<string, string>();
  const patches = new Map<string, string>();
  const embedded = new Set<string>();
  const pendingQuestions = new Set<string>();
  let patch: { id: string; detail: string } | undefined;
  for (const message of messages) {
    if (message.role === "user" || message.id.startsWith("switch-")) {
      patch = undefined;
      pendingQuestions.clear();
    }
    for (const b of message.blocks) {
      if (b.type === "questions") pendingQuestions.add(message.id);
      if (b.type === "activity") {
        if (b.activity.kind === "progress") progress.set(b.activity.title, b.activity.detail);
        if (b.activity.kind === "diff") patch = { id: message.id, detail: b.activity.detail };
      }
      if (b.type === "file_changes" && patch && b.files_changed > 0) {
        patches.set(message.id, patch.detail);
        embedded.add(patch.id);
        patch = undefined;
      }
    }
  }
  const visible = messages.filter(
    (m) =>
      !embedded.has(m.id) &&
      m.blocks.some((b) => {
        if (b.type === "tool_result") return false;
        if (b.type !== "activity") return true;
        const { kind, status, detail } = b.activity;
        return (
          kind !== "progress" && !(kind === "turn" && status === "running") && !(kind === "diff" && !detail)
        );
      }),
  );
  return { progress, patches, visible, pendingQuestions };
}

export interface WorkStepItem {
  key: string;
  msg: ChatMessage;
  blockIndex: number;
  block: Extract<ChatBlock, { type: "reasoning" | "tool_call" }>;
}

export type ChatEntry =
  | {
      kind: "message";
      key: string;
      msg: ChatMessage;
      blockIndex: number;
      block: ChatBlock;
    }
  | {
      kind: "work_group";
      key: string;
      items: WorkStepItem[];
      durationSeconds: number | null;
      toolCount: number;
      failedCount: number;
      isLive: boolean;
    };

function parseTimestampMs(raw?: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(" ", "T")
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatWorkDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

export function formatWorkGroupLabel(group: {
  durationSeconds: number | null;
  toolCount: number;
  isLive: boolean;
}): string {
  const calls = group.toolCount > 0
    ? `${group.toolCount} tool call${group.toolCount === 1 ? "" : "s"}`
    : null;
  if (group.isLive) return calls ? `Working · ${calls}` : "Working";
  const label = calls ?? "Thought process";
  return group.durationSeconds ? `${label} · ${formatWorkDuration(group.durationSeconds)}` : label;
}

export function buildChatEntries(
  visibleMessages: ChatMessage[],
  toolResultsById: Map<string, Extract<ChatBlock, { type: "tool_result" }>>,
  options?: {
    activeTurn?: boolean;
    hasCustomToolCall?: (
      block: Extract<ChatBlock, { type: "tool_call" }>,
      result?: Extract<ChatBlock, { type: "tool_result" }>,
    ) => boolean;
  },
): ChatEntry[] {
  const activeTurn = Boolean(options?.activeTurn);
  const hasCustomToolCall = options?.hasCustomToolCall;
  const entries: ChatEntry[] = [];

  let items: WorkStepItem[] = [];
  let startMs: number | null = null;
  let endMs: number | null = null;

  function flushWork(isLive: boolean, nextMs: number | null) {
    if (!items.length) return;
    let toolCount = 0;
    let failedCount = 0;
    for (const { block } of items) {
      if (block.type !== "tool_call") continue;
      toolCount++;
      if (toolResultsById.get(block.call_id)?.is_error) failedCount++;
    }
    const stopMs = nextMs ?? endMs;
    const seconds = startMs !== null && stopMs !== null ? Math.round((stopMs - startMs) / 1000) : 0;
    entries.push({
      kind: "work_group",
      key: `work:${items[0].key}`,
      items,
      durationSeconds: seconds > 0 ? seconds : null,
      toolCount,
      failedCount,
      isLive,
    });
    items = [];
    startMs = endMs = null;
  }

  // Drivers may batch blocks or send one message per event. Only fold adjacent
  // tool calls and reasoning. Activities have their own disclosure controls.
  for (const msg of visibleMessages) {
    const ms = parseTimestampMs(msg.created_at);
    msg.blocks.forEach((block, blockIndex) => {
      if (block.type === "tool_result") return;
      const key = block.type === "tool_call" && block.call_id
        ? `tool:${block.call_id}`
        : `${msg.id}:${blockIndex}`;
      if (msg.role === "assistant" && (
        block.type === "reasoning" ||
        (block.type === "tool_call" && !hasCustomToolCall?.(block, toolResultsById.get(block.call_id)))
      )) {
        startMs ??= ms;
        endMs = ms ?? endMs;
        items.push({ key, msg, blockIndex, block });
        return;
      }
      flushWork(false, msg.role === "assistant" ? ms : null);
      entries.push({ kind: "message", key, msg, blockIndex, block });
      startMs = msg.role === "user" || msg.role === "assistant" ? ms : null;
    });
  }
  flushWork(activeTurn, null);
  return entries;
}
