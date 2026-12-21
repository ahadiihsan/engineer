import type { ChatAttachmentRef, ChatMessage } from "../types";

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
