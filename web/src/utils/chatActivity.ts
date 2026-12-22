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
          : { type: "tool_call", call_id, name, input: event.input },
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

export const FAILED_ACTIVITY_STATUSES = [
  "failed",
  "denied",
  "errored",
  "notFound",
  "system error",
  "timedOut",
];

export interface WorkStepItem {
  key: string;
  msg: ChatMessage;
  blockIndex: number;
  block: Extract<ChatBlock, { type: "reasoning" | "tool_call" | "activity" | "text" }>;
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
      hasReasoning: boolean;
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
  hasReasoning: boolean;
  isLive: boolean;
}): string {
  if (group.isLive) {
    if (group.toolCount > 0) {
      return `Working · ${group.toolCount} step${group.toolCount === 1 ? "" : "s"}`;
    }
    return "Working";
  }
  if (group.durationSeconds !== null && group.durationSeconds >= 1) {
    return `Worked for ${formatWorkDuration(group.durationSeconds)}`;
  }
  if (group.toolCount > 0) {
    return `${group.toolCount} step${group.toolCount === 1 ? "" : "s"}`;
  }
  if (group.hasReasoning) {
    return "Thought process";
  }
  return "Worked";
}

interface FlatAssistantBlock {
  key: string;
  msg: ChatMessage;
  blockIndex: number;
  block: ChatBlock;
  category: "meta" | "text" | "break";
}

function segmentTimestampRange(
  items: { msg: ChatMessage; block: ChatBlock }[],
  fallbackStartMs: number | null,
  fallbackEndMs: number | null,
): number | null {
  let minMs: number | null = fallbackStartMs;
  let maxMs: number | null = fallbackEndMs;
  const note = (ms: number | null) => {
    if (ms === null) return;
    if (minMs === null || ms < minMs) minMs = ms;
    if (maxMs === null || ms > maxMs) maxMs = ms;
  };
  for (const { msg, block } of items) {
    const msgMs = parseTimestampMs(msg.created_at);
    note(msgMs);
    if (block.type === "activity") {
      for (const row of block.activity.rows) {
        note(row.started_at ?? null);
        note(row.completed_at ?? null);
      }
    }
  }
  if (minMs === null || maxMs === null || maxMs < minMs) return null;
  const seconds = Math.round((maxMs - minMs) / 1000);
  return seconds >= 1 ? seconds : null;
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

  let i = 0;
  let lastUserMs: number | null = null;

  while (i < visibleMessages.length) {
    const msg = visibleMessages[i];
    if (msg.role !== "assistant") {
      if (msg.role === "user") {
        lastUserMs = parseTimestampMs(msg.created_at);
      } else {
        lastUserMs = null;
      }
      msg.blocks.forEach((block, blockIndex) => {
        entries.push({
          kind: "message",
          key: `${msg.id}:${blockIndex}`,
          msg,
          blockIndex,
          block,
        });
      });
      i += 1;
      continue;
    }

    // Collect contiguous assistant messages into a single turn.
    const turnStartIndex = i;
    const flat: FlatAssistantBlock[] = [];
    while (i < visibleMessages.length && visibleMessages[i].role === "assistant") {
      const m = visibleMessages[i];
      m.blocks.forEach((block, blockIndex) => {
        if (block.type === "tool_result") return;
        const key =
          block.type === "tool_call"
            ? `tool:${block.call_id || `${m.id}:${blockIndex}`}`
            : block.type === "activity"
              ? `act:${m.id}`
              : `${m.id}:${blockIndex}`;
        let category: FlatAssistantBlock["category"];
        if (block.type === "reasoning" || block.type === "activity") {
          category = "meta";
        } else if (block.type === "tool_call") {
          const res = toolResultsById.get(block.call_id);
          category = hasCustomToolCall?.(block, res) ? "break" : "meta";
        } else if (block.type === "text") {
          category = "text";
        } else {
          category = "break";
        }
        flat.push({ key, msg: m, blockIndex, block, category });
      });
      i += 1;
    }

    const isLastTurn = i === visibleMessages.length;
    const turnUserMs = turnStartIndex > 0 ? lastUserMs : null;
    lastUserMs = null;

    // Split the turn on break items (questions, file_changes, images, custom tool cards).
    let segStart = 0;
    let firstSegment = true;
    const flushSegment = (segEnd: number) => {
      if (segEnd <= segStart) return;
      const seg = flat.slice(segStart, segEnd);
      let lastMetaIdx = -1;
      for (let k = seg.length - 1; k >= 0; k -= 1) {
        if (seg[k].category === "meta") {
          lastMetaIdx = k;
          break;
        }
      }
      if (lastMetaIdx === -1) {
        for (const item of seg) {
          entries.push({
            kind: "message",
            key: item.key,
            msg: item.msg,
            blockIndex: item.blockIndex,
            block: item.block,
          });
        }
      } else {
        const workItems = seg.slice(0, lastMetaIdx + 1) as Array<
          FlatAssistantBlock & {
            block: Extract<ChatBlock, { type: "reasoning" | "tool_call" | "activity" | "text" }>;
          }
        >;
        const trailing = seg.slice(lastMetaIdx + 1);
        let toolCount = 0;
        let failedCount = 0;
        let hasReasoning = false;
        for (const item of workItems) {
          if (item.block.type === "tool_call") {
            toolCount += 1;
            const res = toolResultsById.get(item.block.call_id);
            if (res?.is_error) failedCount += 1;
          } else if (item.block.type === "reasoning") {
            hasReasoning = true;
          } else if (item.block.type === "activity") {
            if (FAILED_ACTIVITY_STATUSES.includes(item.block.activity.status)) {
              failedCount += 1;
            }
          }
        }
        const trailingFirstMs =
          trailing.length > 0 ? parseTimestampMs(trailing[0].msg.created_at) : null;
        const durationSeconds = segmentTimestampRange(
          workItems,
          firstSegment ? turnUserMs : null,
          trailingFirstMs,
        );
        const isLive = isLastTurn && activeTurn && segEnd === flat.length && trailing.length === 0;
        entries.push({
          kind: "work_group",
          key: `work:${workItems[0].key}`,
          items: workItems.map((item) => ({
            key: item.key,
            msg: item.msg,
            blockIndex: item.blockIndex,
            block: item.block,
          })),
          durationSeconds,
          toolCount,
          failedCount,
          hasReasoning,
          isLive,
        });
        for (const item of trailing) {
          entries.push({
            kind: "message",
            key: item.key,
            msg: item.msg,
            blockIndex: item.blockIndex,
            block: item.block,
          });
        }
      }
      firstSegment = false;
    };

    for (let k = 0; k < flat.length; k += 1) {
      if (flat[k].category === "break") {
        flushSegment(k);
        const brk = flat[k];
        entries.push({
          kind: "message",
          key: brk.key,
          msg: brk.msg,
          blockIndex: brk.blockIndex,
          block: brk.block,
        });
        segStart = k + 1;
      }
    }
    flushSegment(flat.length);
  }

  return entries;
}
