export type ChatPurpose = "general" | "intake";

export interface NewChat {
  runner: string;
  purpose: ChatPurpose;
  model?: string | null;
  thinkingLevel?: string | null;
  title?: string;
  /** Sent as soon as the agent is ready. */
  firstMessage?: { text: string; attachments: string[] };
}

/** Another page asks for a new chat. */
export interface ChatRequest {
  workspace: string;
  start: NewChat;
}
