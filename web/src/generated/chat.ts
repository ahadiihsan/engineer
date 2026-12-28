// Generated from the Rust chat protocol. Do not edit by hand. To update it, run:
// UPDATE_CHAT_TYPES=1 cargo test -p engineer-server chat_types

export type Activity = { kind: ActivityKind, title: string, status: string, detail: string, rows: Array<ActivityRow>, revision: number, };

export type ActivityKind = "turn" | "notice" | "review" | "agents" | "plan" | "diff" | "progress";

export type ActivityRow = { id: string, title: string, status: string, detail: string, started_at: number | null, completed_at: number | null, };

export type ApprovalKind = "permission" | "question";

export type ApprovalQuestion = { id: string, header: string, question: string, multi_select: boolean, options: Array<ApprovalQuestionOption>, };

export type ApprovalQuestionOption = { label: string, description: string, };

export type ChatApprovalLevel = "ask" | "auto_edits" | "auto";

export type ChatAttachmentRef = { id: string, filename: string, mime_type: string, is_image: boolean, url: string, path: string, };

export type ChatBlock =
  | { "type": "prompt_delivery", mode: PromptMode, }
  | { "type": "questions", text: string, questions: Array<ChatQuestion>, }
  | { "type": "activity", activity: Activity, }
  | { "type": "text", text: string, citations?: Array<ChatCitation>, }
  | { "type": "reasoning", text: string, }
  | { "type": "tool_call", call_id: string, name: string, input: unknown, }
  | { "type": "tool_result", call_id: string, name: string, output: string, is_error: boolean, images: Array<ChatAttachmentRef>, }
  | { "type": "image", attachment: ChatAttachmentRef, }
  | { "type": "file_changes", files_changed: number, total_additions: number, total_deletions: number, files: Array<TurnFileChange>, };

export type ChatCitation = { id: number, citation_marker?: string, symbol?: string, kind: ChatCitationKind, title: string, excerpt?: string, resource_id?: string, source_kind?: ResourceSourceKind, target_id?: string, path?: string, start_line?: number, end_line?: number, score?: number, resolvable: boolean, };

export type ChatCitationKind = "resource" | "code";

export type ChatClientMsg =
  | { "type": "send_message", text: string, attachments?: Array<string>, mode?: PromptMode | null, }
  | { "type": "answer_approval", request_id: string, decision: string, answers?: unknown, }
  | { "type": "set_approval_level", level: ChatApprovalLevel, }
  | { "type": "set_model", model: string, }
  | { "type": "switch_runner", runner: string, model?: string | null, }
  | { "type": "set_thinking_level", level?: string | null, }
  | { "type": "remove_queued_prompt", id: string, }
  | { "type": "interrupt" };

export type ChatMessage = { id: string, role: ChatRole, blocks: Array<ChatBlock>, created_at: string, };

export type ChatQuestion = { title: string, options: Array<string>, };

export type ChatRole = "user" | "assistant" | "system";

export type ChatServerEvent =
  | { "type": "heartbeat" }
  | { "type": "activity_updated", message: ChatMessage, }
  | { "type": "snapshot", session_id: string, runner: string, branch: string | null, status: string, approval_level: ChatApprovalLevel, current_model: string | null, current_thinking_level?: string, available_models: Array<ModelOption>, messages: Array<ChatMessage>, pending_approvals: Array<PendingApproval>, queued_prompts: Array<QueuedPrompt>, active_turn: boolean, live_thinking: string, live_text: string, live_citations?: Array<ChatCitation>, }
  | { "type": "queue_updated", session_id: string, queued_prompts: Array<QueuedPrompt>, }
  | { "type": "runner_switched", from_runner: string, runner: string, current_thinking_level: string | null, message: ChatMessage, }
  | { "type": "models_updated", current_model: string | null, available_models: Array<ModelOption>, }
  | { "type": "title_updated", session_id: string, title: string, }
  | { "type": "user_message", message: ChatMessage, }
  | { "type": "assistant_delta", kind: string, delta: string, }
  | { "type": "assistant_message", message: ChatMessage, }
  | { "type": "citations_updated", citations: Array<ChatCitation>, }
  | { "type": "tool_call", call_id: string, name: string, input: unknown, }
  | { "type": "tool_result", call_id: string, name: string, output: string, is_error: boolean, images: Array<ChatAttachmentRef>, }
  | { "type": "approval_request", approval: PendingApproval, }
  | { "type": "approval_resolved", request_id: string, decision: string, }
  | { "type": "turn_state", active_turn: boolean, status: string, }
  | { "type": "error", message: string, };

export type EffortOption = { value: string, label?: string, order?: number, };

export type ModelOption = { id: string, name: string, efforts?: Array<EffortOption>, };

export type PendingApproval = { request_id: string, kind: ApprovalKind, tool_name: string, summary: string, input: unknown, questions: Array<ApprovalQuestion>, };

export type PromptMode = "queue" | "steer";

export type QueuedPrompt = { id: string, text: string, attachments: Array<ChatAttachmentRef>, order: number, mode?: PromptMode, };

export type ResourceSourceKind = "uploaded" | "workspace_file" | "directory_file" | "attachment";

export type TurnFileChange = { target_id: string, path: string, status: string, additions: number, deletions: number, };
