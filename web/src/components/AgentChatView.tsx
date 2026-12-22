import { ChatQuestions } from "./ChatQuestions";
import { buildChatEntries, formatWorkGroupLabel, transcriptActivity } from "../utils/chatActivity";
import type { WorkStepItem } from "../utils/chatActivity";
import { ActivityOutput, ChatActivity } from "./ChatActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiErrorWarningLine,
  RiFileCodeLine,
  RiFileLine,
  RiFileTextLine,
  RiFolderLine,
  RiGitBranchLine,
  RiImageLine,
  RiMicLine,
  RiShieldCheckLine,
  RiSparklingLine,
  RiStopFill,
  RiTableLine,
  RiVideoLine,
} from "@remixicon/react";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { ComposerLoader } from "@/components/application/composer-loader/composer-loader";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Select, SelectItem } from "@/components/base/select/select";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { AgentSelector } from "./AgentSelector";
import { ChangedFilesCard } from "./ChangedFilesCard";
import { ModelSelector } from "./ModelSelector";
import { SessionUsageDialog } from "./SessionUsageDialog";
import { RichMarkdown, type LocalFileCitation } from "./RichMarkdown";
import type {
  ChatApprovalLevel,
  ChatAttachmentRef,
  ChatBlock,
  ChatCitation,
  ChatMessage,
  ChatModelOption,
  ChatPromptMode,
  ChatQueuedPrompt,
  PendingApproval,
} from "../types";
import { MentionEditor } from "./MentionEditor";
import type { MentionEditorHandle, Segment } from "./MentionEditor";
import { MentionPopup } from "./MentionPopup";
import {
  mentionIcon,
  mentionLabel,
  parseMentions,
  serializeMentions,
} from "../utils/mentions";

export interface ComposerAttachmentItem {
  localId: string;
  filename: string;
  previewUrl?: string;
  uploading: boolean;
  progress?: number;
  error?: string;
  uploaded?: ChatAttachmentRef;
}

export interface AgentChatSuggestion {
  label: string;
  prompt: string;
}

interface AgentChatViewProps {
  workspace: string;
  branch?: string;
  contextPercent?: number;
  itemId: string;
  sessionId: string | null;
  theme: "light" | "dark";
  messages: ChatMessage[];
  pendingApprovals: PendingApproval[];
  approvalLevel: ChatApprovalLevel;
  currentModel: string | null;
  availableModels: ChatModelOption[];
  currentRunner?: string;
  availableRunners?: string[];
  thinkingLevel?: string | null;
  activeTurn: boolean;
  liveThinking: string;
  liveText: string;
  liveCitations?: ChatCitation[];
  connected: boolean;
  disconnectedPlaceholder?: string;
  readOnly?: boolean;
  queuedPrompts: ChatQueuedPrompt[];
  onRemoveQueuedPrompt?: (id: string) => void;
  onSendMessage: (text: string, attachmentFilenames: string[], mode?: ChatPromptMode) => boolean;
  onAnswerApproval: (requestId: string, decision: string, answers?: Record<string, string>) => void;
  onChangeApprovalLevel: (level: ChatApprovalLevel) => void;
  onChangeModel: (model: string) => void;
  onChangeRunner?: (runner: string) => void;
  onChangeThinkingLevel?: (level: string) => void;
  onInterrupt: () => void;
  attachmentUploadUrl?: string;
  branchControl?: ReactNode;
  resourcesControl?: ReactNode;
  sessionUsageUrl?: string;
  footerSlot?: ReactNode;
  suggestions?: AgentChatSuggestion[];
  onOpenLocalFile?: (citation: LocalFileCitation) => void;
  onOpenCitation?: (citation: ChatCitation) => void;
  onReviewChanges?: (focusKey?: string) => void;
  renderToolCall?: (
    call: { call_id: string; name: string; input: unknown },
    result?: { output: string; is_error: boolean },
  ) => ReactNode;
}

function summarizeToolInput(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  const candidate =
    obj.command ??
    obj.CommandLine ??
    obj.file_path ??
    obj.path ??
    obj.Path ??
    obj.TargetFile ??
    obj.DirectoryPath ??
    obj.pattern ??
    obj.query ??
    obj.Query ??
    obj.url ??
    obj.title;
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!trimmed) return "";
    const looksLikePath = trimmed.startsWith("/") && !trimmed.includes(" ");
    const display = looksLikePath
      ? trimmed.split("/").filter(Boolean).slice(-2).join("/")
      : trimmed;
    const base = display.split("/").pop() ?? display;
    if (name.toLowerCase().includes(base.toLowerCase())) {
      return "";
    }
    return display.length > 72 ? `…${display.slice(-69)}` : display;
  }
  return "";
}

function attachmentIcon(filename: string) {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (["csv", "xls", "xlsx", "tsv"].includes(ext)) return RiTableLine;
  if (["json", "ts", "tsx", "js", "jsx", "rs", "py", "html", "css"].includes(ext)) return RiFileCodeLine;
  if (["mp4", "mov", "webm", "avi", "mkv"].includes(ext)) return RiVideoLine;
  if (["pdf", "md", "txt", "doc", "docx", "log"].includes(ext)) return RiFileTextLine;
  return RiFileLine;
}

function uploadAttachmentWithProgress(
  url: string,
  payload: { filename: string; data_base64: string },
  onProgress: (pct: number) => void
): Promise<ChatAttachmentRef> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        const pct = Math.min(95, Math.max(1, Math.round((e.loaded / e.total) * 95)));
        onProgress(pct);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as ChatAttachmentRef);
        } catch {
          reject(new Error("Invalid server response"));
        }
      } else {
        try {
          const err = JSON.parse(xhr.responseText) as { error?: string };
          reject(new Error(err.error ?? "Upload failed"));
        } catch {
          reject(new Error("Upload failed"));
        }
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.send(JSON.stringify(payload));
  });
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result);
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function ToolCallCard({
  progress,
  name,
  input,
  result,
  onPreviewImage,
}: {
  name: string;
  input: unknown;
  progress?: string;
  result?: Extract<ChatBlock, { type: "tool_result" }>;
  onPreviewImage: (url: string, alt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = summarizeToolInput(name, input);
  const isRunning = !result;
  const isError = Boolean(result?.is_error);

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-start text-caption-1-medium text-text-tertiary transition-colors hover:text-text-primary cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        {isRunning && (
          <span
            aria-label="Running"
            className="size-1.5 shrink-0 rounded-full bg-accent-500 animate-pulse"
          />
        )}
        <span className="shrink-0 text-text-secondary group-hover:text-text-primary">
          {name === "commandExecution" ? "Command" : name === "fileChange" ? "File changes" : name === "mcpToolCall" ? "Tool" : name}
        </span>
        {summary && (
          <span className="truncate font-mono text-caption-2-regular text-text-tertiary">
            {summary}
          </span>
        )}
        {isError && (
          <span className="shrink-0 text-caption-2-semibold text-text-error-primary">
            failed
          </span>
        )}
        {open ? (
          <RiArrowDownSLine
            aria-hidden
            className="size-3.5 shrink-0 text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary"
          />
        ) : (
          <RiArrowRightSLine
            aria-hidden
            className="size-3.5 shrink-0 text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary"
          />
        )}
      </button>
      {open && (
        <div className="mt-1.5 flex flex-col gap-2 rounded-xl border border-separator-border bg-background-secondary-default p-3">
          {input !== null && input !== undefined && (
            <div>
              <div className="mb-1 text-caption-2-semibold text-text-tertiary">Input</div>
              <pre className="max-h-40 overflow-auto rounded-lg bg-background-primary-default p-2 font-mono text-caption-2-medium text-text-secondary whitespace-pre-wrap wrap-anywhere">
                {typeof input === "string" ? input : JSON.stringify(input, null, 2)}
              </pre>
            </div>
          )}
          {!result && progress && <ActivityOutput text={progress} />}
          {result && (
            <div>
              <div className="mb-1 text-caption-2-semibold text-text-tertiary">Output</div>
              <pre className="max-h-56 overflow-auto rounded-lg bg-background-primary-default p-2 font-mono text-caption-2-medium text-text-primary whitespace-pre-wrap wrap-anywhere">
                {result.output || "(empty output)"}
              </pre>
              {result.images && result.images.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {result.images.map((img) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => onPreviewImage(img.url, img.filename)}
                      className="size-16 overflow-hidden rounded-lg border border-separator-border cursor-pointer hover:border-accent-500"
                    >
                      <img src={img.url} alt={img.filename} className="size-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReasoningBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group inline-flex items-center gap-1 rounded-md py-0.5 text-start text-caption-1-medium text-text-tertiary transition-colors hover:text-text-secondary cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        <span>Thought process</span>
        {open ? (
          <RiArrowDownSLine aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
        ) : (
          <RiArrowRightSLine aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
        )}
      </button>
      {open && (
        <div className="mt-1.5 border-s-2 border-separator-border ps-3 text-caption-1-regular text-text-secondary whitespace-pre-wrap wrap-anywhere">
          {text}
        </div>
      )}
    </div>
  );
}

function WorkStepsGroup({
  items,
  durationSeconds,
  toolCount,
  failedCount,
  hasReasoning,
  isLive,
  toolResultsById,
  toolProgress,
  theme,
  onOpenLocalFile,
  onOpenCitation,
  onPreviewImage,
}: {
  items: WorkStepItem[];
  durationSeconds: number | null;
  toolCount: number;
  failedCount: number;
  hasReasoning: boolean;
  isLive: boolean;
  toolResultsById: Map<string, Extract<ChatBlock, { type: "tool_result" }>>;
  toolProgress: Map<string, string>;
  theme: "light" | "dark";
  onOpenLocalFile?: (citation: LocalFileCitation) => void;
  onOpenCitation?: (citation: ChatCitation) => void;
  onPreviewImage: (url: string, alt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = formatWorkGroupLabel({ durationSeconds, toolCount, hasReasoning, isLive });

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-start text-caption-1-medium text-text-tertiary transition-colors hover:text-text-primary cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        {isLive ? (
          <AgentThinking
            variant="wave"
            label={label}
            showTimer
            className="min-w-0 text-caption-1-medium"
          />
        ) : (
          <span>{label}</span>
        )}
        {failedCount > 0 && (
          <span className="shrink-0 text-caption-2-semibold text-text-error-primary">
            · {failedCount} failed
          </span>
        )}
        {open ? (
          <RiArrowDownSLine
            aria-hidden
            className="size-3.5 shrink-0 text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary"
          />
        ) : (
          <RiArrowRightSLine
            aria-hidden
            className="size-3.5 shrink-0 text-foreground-icon-tertiary group-hover:text-foreground-icon-secondary"
          />
        )}
      </button>
      {open && (
        <div className="mt-1.5 ms-1.5 flex min-w-0 flex-col gap-1.5 border-s border-separator-border ps-3">
          {items.map((item) => {
            const { block } = item;
            if (block.type === "reasoning") {
              return <ReasoningBlock key={item.key} text={block.text} />;
            }
            if (block.type === "activity") {
              return <ChatActivity key={item.key} activity={block.activity} />;
            }
            if (block.type === "tool_call") {
              return (
                <ToolCallCard
                  key={item.key}
                  name={block.name}
                  input={block.input}
                  progress={toolProgress.get(block.call_id)}
                  result={toolResultsById.get(block.call_id)}
                  onPreviewImage={onPreviewImage}
                />
              );
            }
            return (
              <div key={item.key} className="chat-prose min-w-0 text-caption-1-regular text-text-secondary">
                <RichMarkdown
                  content={block.text}
                  theme={theme}
                  onOpenLocalFile={onOpenLocalFile}
                  citations={block.citations}
                  onOpenCitation={onOpenCitation}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function UserTextBubble({ text }: { text: string }) {
  const isLong = text.length > 420 || text.split("\n").length > 8;
  const [expanded, setExpanded] = useState(false);
  const segments = parseMentions(text);
  const hasMentions = segments.some((s) => s.type === "mention");

  return (
    <div className="flex max-w-[72%] flex-col items-end gap-1">
      <div className="w-full rounded-2xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5 text-body-2-regular leading-relaxed text-text-primary">
        <div
          className={cx(
            "whitespace-pre-wrap wrap-anywhere",
            isLong && !expanded && "line-clamp-4"
          )}
        >
          {hasMentions
            ? segments.map((seg, i) => {
                if (seg.type === "text") return <span key={i}>{seg.text}</span>;
                const Icon = mentionIcon(seg);
                return (
                  <span
                    key={i}
                    title={mentionLabel(seg)}
                    className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-separator-border bg-background-tertiary-default px-1.5 py-px align-baseline text-caption-1-medium text-text-primary"
                  >
                    <span aria-hidden className="shrink-0 text-text-tertiary">@</span>
                    <Icon aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                    <span className="truncate">
                      {seg.kind === "gh-issue" ? (
                        <>
                          <span className="text-text-tertiary">gh-issue </span>
                          {seg.target}/{seg.path}
                        </>
                      ) : (
                        <>
                          <span className="text-text-tertiary">{seg.target}/</span>
                          {seg.path}
                        </>
                      )}
                    </span>
                  </span>
                );
              })
            : text}
        </div>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1.5 rounded text-caption-1-medium text-text-tertiary hover:text-text-primary cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            {expanded ? "Show less" : "Show full prompt"}
          </button>
        )}
      </div>
    </div>
  );
}

function ApprovalCard({
  approval,
  onAnswer,
}: {
  approval: PendingApproval;
  onAnswer: (requestId: string, decision: string, answers?: Record<string, string>) => void;
}) {
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string[]>>({});

  if (approval.kind === "question" && approval.questions.length > 0) {
    const buildAnswerPayload = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const q of approval.questions) {
        const key = q.id || q.question;
        const vals = selectedAnswers[key] ?? [];
        if (vals.length > 0) {
          out[q.question] = vals.join(", ");
        }
      }
      return out;
    };

    return (
      <div className="rounded-2xl border border-accent-300 bg-background-primary-default p-3.5 shadow-xs flex flex-col gap-3">
        <div className="flex items-center gap-2 text-caption-1-semibold text-text-primary">
          <RiShieldCheckLine aria-hidden className="size-4 text-accent-600" />
          <span>Agent question</span>
        </div>
        {approval.questions.map((q) => {
          const key = q.id || q.question;
          const current = selectedAnswers[key] ?? [];
          return (
            <div key={q.id || q.question} className="flex flex-col gap-1.5">
              {q.header && (
                <div className="text-caption-2-semibold uppercase tracking-wide text-text-tertiary">
                  {q.header}
                </div>
              )}
              <div className="text-body-medium text-text-primary">{q.question}</div>
              {q.options.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((opt) => {
                    const chosen = current.includes(opt.label);
                    return (
                      <Button
                        key={opt.label}
                        variant={chosen ? "primary" : "secondary"}
                        size="small"
                        title={opt.description || undefined}
                        onClick={() =>
                          setSelectedAnswers((prev) => {
                            const prevList = prev[key] ?? [];
                            if (q.multi_select) {
                              const nextList = prevList.includes(opt.label)
                                ? prevList.filter((v) => v !== opt.label)
                                : [...prevList, opt.label];
                              return { ...prev, [key]: nextList };
                            }
                            return { ...prev, [key]: [opt.label] };
                          })
                        }
                      >
                        {opt.label}
                      </Button>
                    );
                  })}
                </div>
              ) : (
                <input
                  type="text"
                  placeholder="Type your answer..."
                  value={current[0] ?? ""}
                  onChange={(e) =>
                    setSelectedAnswers((prev) => ({
                      ...prev,
                      [key]: e.target.value ? [e.target.value] : [],
                    }))
                  }
                  className="rounded-lg border border-border-button-default bg-background-secondary-default px-3 py-1.5 text-body-regular text-text-primary outline-none focus:border-border-focus-ring"
                />
              )}
            </div>
          );
        })}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="small"
            onClick={() => onAnswer(approval.request_id, "deny")}
          >
            Dismiss
          </Button>
          <Button
            variant="primary"
            size="small"
            leadingIcon={RiCheckLine}
            onClick={() => onAnswer(approval.request_id, "allow_once", buildAnswerPayload())}
          >
            Submit answer
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-separator-border bg-status-yellow-background p-3.5 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-caption-1-semibold text-status-yellow-text">
          <RiShieldCheckLine aria-hidden className="size-4 shrink-0" />
          <span>Permission requested: {approval.tool_name}</span>
        </span>
      </div>
      <div className="rounded-lg bg-background-primary-default/80 px-3 py-2 font-mono text-caption-2-medium text-text-primary whitespace-pre-wrap wrap-anywhere">
        {approval.summary}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="small"
          onClick={() => onAnswer(approval.request_id, "deny")}
        >
          Deny
        </Button>
        <Button
          variant="primary"
          size="small"
          leadingIcon={RiCheckLine}
          onClick={() => onAnswer(approval.request_id, "allow_once")}
        >
          Allow once
        </Button>
      </div>
    </div>
  );
}

export function AgentChatView({
  workspace,
  branch,
  contextPercent,
  itemId,
  sessionId,
  theme,
  messages,
  pendingApprovals,
  approvalLevel,
  currentModel,
  availableModels,
  currentRunner,
  availableRunners,
  thinkingLevel,
  activeTurn,
  liveThinking,
  liveText,
  liveCitations,
  connected,
  disconnectedPlaceholder = "Connecting to agent…",
  readOnly = false,
  queuedPrompts,
  onRemoveQueuedPrompt,
  onSendMessage,
  onAnswerApproval,
  onChangeApprovalLevel,
  onChangeModel,
  onChangeRunner,
  onChangeThinkingLevel,
  onInterrupt,
  attachmentUploadUrl,
  branchControl,
  resourcesControl,
  sessionUsageUrl,
  footerSlot,
  suggestions,
  onOpenLocalFile,
  onOpenCitation,
  onReviewChanges,
  renderToolCall,
}: AgentChatViewProps) {
  const draftKey = sessionId ? `engineer.chatDraft:${JSON.stringify([workspace, itemId, sessionId])}` : null;
  const [draftSegments, setDraftSegments] = useState<Segment[]>(() => {
    try {
      const stored = draftKey && localStorage.getItem(draftKey);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });
  const draftText = serializeMentions(draftSegments);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const mentionEditorRef = useRef<MentionEditorHandle>(null);
  const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [listening, setListening] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  const followTail = useRef(true);
  useEffect(() => { followTail.current = true; }, [sessionId]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fade = useScrollFade();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const speechSupported =
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

  const toggleVoiceInput = useCallback(() => {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const SpeechRec = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event) => {
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const item = event.results[i]?.[0]?.transcript;
        if (item) parts.push(item);
      }
      const spoken = parts.join(" ").trim();
      if (spoken) {
        mentionEditorRef.current?.appendText(spoken);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }, [listening]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  // Pair tool_result blocks by call_id so each tool call renders as a single card
  const toolResultsById = useMemo(() => {
    const map = new Map<string, Extract<ChatBlock, { type: "tool_result" }>>();
    for (const m of messages) {
      for (const b of m.blocks) {
        if (b.type === "tool_result") {
          map.set(b.call_id, b);
        }
      }
    }
    return map;
  }, [messages]);

  const { progress: toolProgress, patches, visible: visibleMessages, pendingQuestions } = useMemo(
    () => transcriptActivity(messages),
    [messages]
  );
  const chatEntries = useMemo(
    () =>
      buildChatEntries(visibleMessages, toolResultsById, {
        activeTurn,
        hasCustomToolCall: renderToolCall
          ? (block, result) => Boolean(renderToolCall(block, result))
          : undefined,
      }),
    [visibleMessages, toolResultsById, activeTurn, renderToolCall]
  );
  const hasLiveWorkGroup = useMemo(
    () => activeTurn && chatEntries.some((entry) => entry.kind === "work_group" && entry.isLive),
    [activeTurn, chatEntries]
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el && followTail.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, liveText, liveThinking, pendingApprovals.length, sessionId]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const uploadFiles = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const isImg = file.type.startsWith("image/");
        const previewUrl = isImg ? URL.createObjectURL(file) : undefined;
        setAttachments((prev) => [
          ...prev,
          { localId, filename: file.name, previewUrl, uploading: true, progress: 5 },
        ]);
        try {
          const dataBase64 = await fileToBase64(file);
          const url =
            attachmentUploadUrl ??
            `/api/work-items/${encodeURIComponent(itemId)}/attachments?workspace=${encodeURIComponent(workspace)}`;
          const uploaded = await uploadAttachmentWithProgress(
            url,
            { filename: file.name, data_base64: dataBase64 },
            (pct) => {
              setAttachments((prev) =>
                prev.map((a) => (a.localId === localId ? { ...a, progress: pct } : a))
              );
            }
          );
          setAttachments((prev) =>
            prev.map((a) =>
              a.localId === localId ? { ...a, uploading: false, progress: 100, uploaded } : a
            )
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Upload failed";
          setAttachments((prev) =>
            prev.map((a) => (a.localId === localId ? { ...a, uploading: false, error: msg } : a))
          );
        }
      }
    },
    [itemId, workspace]
  );

  const handlePasteFiles = (files: File[]) => {
    if (files.length > 0) void uploadFiles(files);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (readOnly) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void uploadFiles(files);
    }
  };

  const uploadingAny = attachments.some((a) => a.uploading);
  const readyAttachments = attachments.filter((a) => a.uploaded).map((a) => a.uploaded!);
  const orderedQueuedPrompts = useMemo(
    () => [...queuedPrompts].sort((a, b) => a.order - b.order),
    [queuedPrompts],
  );
  const supportsDeliveryModes = ["agy", "opencode", "commandcode"].includes(currentRunner ?? "");
  const canChooseDelivery = activeTurn && supportsDeliveryModes;
  const defaultDelivery: ChatPromptMode | undefined = supportsDeliveryModes ? "queue" : undefined;
  const canSend =
    Boolean(sessionId) && !readOnly && connected && !uploadingAny && (draftText.trim().length > 0 || readyAttachments.length > 0);

  const dispatchMessage = (text: string, attachmentFilenames: string[], mode?: ChatPromptMode) => {
    if (!onSendMessage(text, attachmentFilenames, mode)) return;
    mentionEditorRef.current?.clear();
    setMentionQuery(null);
    for (const a of attachments) {
      if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    }
    setAttachments([]);
  };

  const submitMessage = (mode: ChatPromptMode | undefined = defaultDelivery) => {
    if (!canSend) return;
    dispatchMessage(draftText.trim(), readyAttachments.map((a) => a.filename), mode);
  };

  const sendSuggestion = (prompt: string) => {
    if (!connected || readOnly || uploadingAny) return;
    dispatchMessage(prompt, readyAttachments.map((a) => a.filename), defaultDelivery);
  };

  const handleEditorChange = (segments: Segment[]) => {
    const text = serializeMentions(segments);
    setDraftSegments(segments);
    if (!draftKey) return;
    try {
      if (text) localStorage.setItem(draftKey, JSON.stringify(segments));
      else localStorage.removeItem(draftKey);
    } catch {
      // Draft editing still works when browser storage is unavailable.
    }
  };

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background-primary-default"
      onDragOver={(e) => {
        if (readOnly) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent-500 bg-accent-50/80 text-body-medium text-accent-700">
          Drop images or files to attach
        </div>
      )}

      {/* Transcript */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            followTail.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            fade.onScroll(event);
          }}
          className="h-full overflow-y-auto px-5 py-4"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col px-1">
            {visibleMessages.length === 0 && !activeTurn && (
              <div className="my-auto flex flex-col items-center gap-2 py-12 text-center text-caption-1-regular text-text-tertiary">
                <RiImageLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
                <span>Send a message or paste/drop an image to start collaborating.</span>
                {!readOnly && suggestions && suggestions.length > 0 && (
                  <div className="mt-2 flex flex-wrap justify-center gap-2">
                    {suggestions.map((suggestion) => (
                      <Button
                        key={suggestion.label}
                        variant="secondary"
                        size="small"
                        leadingIcon={RiSparklingLine}
                        disabled={!connected || uploadingAny}
                        onClick={() => sendSuggestion(suggestion.prompt)}
                      >
                        {suggestion.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {chatEntries.map((entry, entryIdx) => {
              const prevEntry = entryIdx > 0 ? chatEntries[entryIdx - 1] : null;
              const prevRole = prevEntry
                ? prevEntry.kind === "work_group"
                  ? "assistant"
                  : prevEntry.msg.role
                : null;
              const currRole = entry.kind === "work_group" ? "assistant" : entry.msg.role;
              const isSameAssistantTurn = currRole === "assistant" && prevRole === "assistant";
              const prevWasWorkGroup = prevEntry?.kind === "work_group";

              const spacingClass =
                entryIdx === 0
                  ? ""
                  : isSameAssistantTurn
                    ? prevWasWorkGroup
                      ? "mt-2.5"
                      : "mt-2"
                    : "mt-5";

              if (entry.kind === "work_group") {
                return (
                  <div key={entry.key} className={cx(spacingClass, "flex flex-col gap-1.5")}>
                    <WorkStepsGroup
                      items={entry.items}
                      durationSeconds={entry.durationSeconds}
                      toolCount={entry.toolCount}
                      failedCount={entry.failedCount}
                      hasReasoning={entry.hasReasoning}
                      isLive={entry.isLive}
                      toolResultsById={toolResultsById}
                      toolProgress={toolProgress}
                      theme={theme}
                      onOpenLocalFile={onOpenLocalFile}
                      onOpenCitation={onOpenCitation}
                      onPreviewImage={(url, alt) => setLightbox({ url, alt })}
                    />
                  </div>
                );
              }

              const { msg, block, blockIndex: idx } = entry;

              if (msg.role === "system") {
                if (idx > 0) return null;
                const systemText = msg.blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
                if (msg.id.startsWith("switch-")) {
                  return (
                    <div
                      key={msg.id}
                      className={cx(spacingClass, "flex items-center gap-3 py-1")}
                    >
                      <span className="h-px flex-1 bg-separator-border" />
                      <span className="shrink-0 text-caption-2-medium text-text-tertiary">
                        {systemText}
                      </span>
                      <span className="h-px flex-1 bg-separator-border" />
                    </div>
                  );
                }
                return (
                  <div
                    key={msg.id}
                    className={cx(
                      spacingClass,
                      "flex items-start gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2 text-caption-1-regular text-text-error-primary"
                    )}
                  >
                    <RiErrorWarningLine aria-hidden className="size-4 shrink-0 mt-0.5" />
                    <span className="whitespace-pre-wrap wrap-anywhere">
                      {systemText}
                    </span>
                  </div>
                );
              }

              if (msg.role === "user") {
                if (idx > 0) return null;
                const delivery = msg.blocks.find((b) => b.type === "prompt_delivery");
                const images = msg.blocks.filter(
                  (b): b is Extract<ChatBlock, { type: "image" }> => b.type === "image"
                );
                const texts = msg.blocks.filter(
                  (b): b is Extract<ChatBlock, { type: "text" }> => b.type === "text"
                );
                return (
                  <div key={msg.id} className={cx(spacingClass, "flex flex-col items-end gap-1.5")}>
                    {delivery && (
                      <Chip variant="caption" color={delivery.mode === "steer" ? "blue" : "gray"}>
                        {delivery.mode === "steer" ? "Steering prompt" : "Queued follow-up"}
                      </Chip>
                    )}
                    {images.length > 0 && (
                      <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
                        {images.map(({ attachment }) =>
                          attachment.is_image ? (
                            <button
                              key={attachment.id}
                              type="button"
                              onClick={() => setLightbox({ url: attachment.url, alt: attachment.filename })}
                              className="size-16 overflow-hidden rounded-xl border border-separator-border cursor-pointer hover:border-accent-500"
                            >
                              <img
                                src={attachment.url}
                                alt={attachment.filename}
                                className="size-full object-cover"
                              />
                            </button>
                          ) : (
                            <a
                              key={attachment.id}
                              href={attachment.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-separator-border bg-background-secondary-default px-2.5 py-1.5 text-caption-1-medium text-text-primary hover:border-accent-400"
                            >
                              <RiFileTextLine aria-hidden className="size-3.5" />
                              <span className="max-w-40 truncate">{attachment.filename}</span>
                            </a>
                          )
                        )}
                      </div>
                    )}
                    {texts.length > 0 && (
                      <UserTextBubble text={texts.map((t) => t.text).join("\n\n")} />
                    )}
                  </div>
                );
              }

              return (
                <div key={entry.key} className={cx(spacingClass, "flex flex-col gap-1.5")}>
                  {(() => {
                    if (block.type === "reasoning") {
                      return <ReasoningBlock text={block.text} />;
                    }
                    if (block.type === "questions") {
                      if (readOnly || !pendingQuestions.has(msg.id)) {
                        return <div className="whitespace-pre-wrap wrap-anywhere text-body-regular text-text-secondary">{block.text}</div>;
                      }
                      return (
                        <ChatQuestions
                          questions={block.questions}
                          disabled={!connected || !sessionId || activeTurn}
                          onReply={(text) => onSendMessage(text, [])}
                        />
                      );
                    }
                    if (block.type === "activity") return <ChatActivity activity={block.activity} />;
                    if (block.type === "tool_call") {
                      const result = toolResultsById.get(block.call_id);
                      const custom = renderToolCall?.(block, result);
                      if (custom) {
                        return <div>{custom}</div>;
                      }
                      return (
                        <ToolCallCard
                          name={block.name}
                          input={block.input}
                          progress={toolProgress.get(block.call_id)}
                          result={result}
                          onPreviewImage={(url, alt) => setLightbox({ url, alt })}
                        />
                      );
                    }
                    if (block.type === "text") {
                      return (
                        <div className="chat-prose min-w-0 text-text-primary">
                          <RichMarkdown
                            content={block.text}
                            theme={theme}
                            onOpenLocalFile={onOpenLocalFile}
                            citations={block.citations}
                            onOpenCitation={onOpenCitation}
                          />
                        </div>
                      );
                    }
                    if (block.type === "file_changes") {
                      return (
                        <ChangedFilesCard
                          diff={block}
                          patch={patches.get(msg.id)}
                          onReview={(focusKey) => onReviewChanges?.(focusKey)}
                          onSelectFile={(file) =>
                            onReviewChanges?.(`${file.target_id}::${file.path}`)
                          }
                        />
                      );
                    }
                    if (block.type === "image") {
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({ url: block.attachment.url, alt: block.attachment.filename })
                          }
                          className="size-24 overflow-hidden rounded-xl border border-separator-border cursor-pointer hover:border-accent-500"
                        >
                          <img
                            src={block.attachment.url}
                            alt={block.attachment.filename}
                            className="size-full object-cover"
                          />
                        </button>
                      );
                    }
                    return null;
                  })()}
                </div>
              );
            })}

            {/* Live streaming turn */}
            {activeTurn && (liveThinking || liveText || !hasLiveWorkGroup) && (
              <div className={cx(visibleMessages.length > 0 && "mt-3", "flex flex-col gap-1.5")}>
                {liveThinking && <ReasoningBlock text={liveThinking} />}
                {liveText ? (
                  <div className={cx("chat-prose min-w-0 text-text-primary", liveThinking && "mt-1.5")}>
                    <RichMarkdown
                      content={liveText}
                      theme={theme}
                      onOpenLocalFile={onOpenLocalFile}
                      citations={liveCitations}
                      onOpenCitation={onOpenCitation}
                    />
                  </div>
                ) : !hasLiveWorkGroup ? (
                  <AgentThinking variant="wave" label="Working" showTimer />
                ) : null}
              </div>
            )}

            {/* Inline pending approvals */}
            {pendingApprovals.map((approval) => (
              <div key={approval.request_id} className="mt-4">
                <ApprovalCard
                  approval={approval}
                  onAnswer={onAnswerApproval}
                />
              </div>
            ))}

            {footerSlot}
          </div>
        </div>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
      </div>

      {/* Queued prompts */}
      {orderedQueuedPrompts.length > 0 && (
        <div className="shrink-0 px-5 pt-2">
          <div className="mx-auto w-full max-w-3xl">
            <section
              aria-label="Queued prompts"
              className="flex flex-col gap-1.5 rounded-2xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5"
            >
              <div className="flex items-center gap-1.5 text-caption-2-semibold text-text-secondary">
                <span>Queued prompts</span>
                <span className="rounded-full bg-background-tertiary-default px-1.5 tabular-nums text-text-tertiary">
                  {orderedQueuedPrompts.length}
                </span>
              </div>
              <ol className="flex flex-col gap-1.5">
                {orderedQueuedPrompts.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start gap-2 rounded-xl border border-separator-border bg-background-primary-default px-2.5 py-1.5"
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-background-tertiary-default text-caption-2-semibold tabular-nums text-text-secondary"
                    >
                      {item.order}
                    </span>
                    <div className="min-w-0 flex-1">
                      {item.mode && (
                        <span className="text-caption-2-medium text-text-secondary">
                          {item.mode === "steer" ? "After next tool step" : "After current turn"}
                        </span>
                      )}
                      <p className="line-clamp-2 text-caption-1-medium text-text-primary">
                        {item.text}
                      </p>
                      {item.attachments.length > 0 && (
                        <span className="mt-0.5 inline-flex max-w-full items-center gap-1 text-caption-2-regular text-text-tertiary">
                          <RiFileLine aria-hidden className="size-3 shrink-0" />
                          <span className="truncate">
                            {item.attachments.length === 1
                              ? item.attachments[0].filename
                              : `${item.attachments.length} attachments`}
                          </span>
                        </span>
                      )}
                    </div>
                    {!readOnly && onRemoveQueuedPrompt && (
                      <button
                        type="button"
                        aria-label="Remove queued prompt"
                        title="Remove queued prompt"
                        onClick={() => onRemoveQueuedPrompt(item.id)}
                        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                      >
                        <RiCloseLine aria-hidden className="size-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>
      )}

      {/* Composer */}
      {!readOnly && (
        <div className="shrink-0 bg-background-primary-default px-5 pb-3.5 pt-1.5">
          <div className="mx-auto w-full max-w-3xl">
          {/* Context bar tucked behind the composer card */}
          <div className="mx-4 flex items-center justify-between gap-3 rounded-t-2xl border border-b-0 border-separator-border bg-background-secondary-default px-3.5 pt-1.5 pb-3.5 -mb-2.5 text-caption-1-medium text-text-secondary">
            <div className="flex min-w-0 items-center gap-3">
              {branchControl ?? (branch && (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <RiGitBranchLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-secondary" />
                  <span className="truncate">{branch}</span>
                </span>
              ))}
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <RiFolderLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-secondary" />
                <span className="truncate">{workspace}</span>
              </span>
              {resourcesControl}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {typeof contextPercent === "number" && (
                <span className="inline-flex shrink-0 items-center gap-1.5 tabular-nums text-text-secondary">
                  <svg className="size-3.5 -rotate-90" viewBox="0 0 16 16" aria-hidden>
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className="text-separator-border-strong"
                    />
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeDasharray={2 * Math.PI * 6}
                      strokeDashoffset={
                        2 * Math.PI * 6 * (1 - Math.max(0, Math.min(100, contextPercent)) / 100)
                      }
                      className="text-foreground-icon-secondary"
                    />
                  </svg>
                  <span>{Math.round(contextPercent)}%</span>
                </span>
              )}
              {sessionUsageUrl && (
                <SessionUsageDialog key={sessionUsageUrl} url={sessionUsageUrl} activeTurn={activeTurn} />
              )}
            </div>
          </div>

          <ComposerLoader
            active={activeTurn}
            radius={22}
            className="relative z-10 w-full rounded-[22px] shadow-sm"
          >
            <div className="flex w-full flex-col gap-2.5 rounded-[22px] border border-separator-border bg-transparent px-3.5 pt-3 pb-2.5">
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att) => {
                    const FileIcon = attachmentIcon(att.filename);
                    const pct = Math.max(0, Math.min(100, att.progress ?? 0));
                    return (
                      <div
                        key={att.localId}
                        className={cx(
                          "group relative flex size-14 shrink-0 flex-col justify-between overflow-hidden rounded-xl border bg-background-primary-default",
                          att.error ? "border-border-error-default" : "border-separator-border"
                        )}
                      >
                        {/* Animated perimeter progress border while uploading */}
                        {att.uploading && (
                          <svg
                            aria-hidden
                            viewBox="0 0 56 56"
                            className="pointer-events-none absolute inset-0 z-10 size-full"
                          >
                            <rect
                              x="1"
                              y="1"
                              width="54"
                              height="54"
                              rx="11"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              pathLength={100}
                              strokeDasharray={`${Math.max(12, pct)} 100`}
                              className="text-accent-500 transition-[stroke-dasharray] duration-200 ease-out"
                              style={{
                                animation:
                                  pct < 15
                                    ? "bui-composer-loader-dash 1.8s linear infinite"
                                    : undefined,
                              }}
                            />
                          </svg>
                        )}

                        {att.previewUrl ? (
                          <img
                            src={att.previewUrl}
                            alt={att.filename}
                            className={cx(
                              "size-full object-cover",
                              att.uploading && "opacity-75 transition-opacity"
                            )}
                          />
                        ) : (
                          <div className="flex size-full flex-col justify-between p-1.5">
                            <div className="flex items-start justify-between gap-1">
                              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-background-secondary-default text-foreground-icon-secondary">
                                <FileIcon aria-hidden className="size-3.5" />
                              </span>
                            </div>
                            <span className="truncate text-caption-2-medium text-text-secondary">
                              {att.filename}
                            </span>
                          </div>
                        )}

                        {att.uploading ? (
                          <span className="absolute right-1 top-1 z-20 rounded bg-background-primary-default/90 px-1 text-caption-2-semibold tabular-nums text-accent-500">
                            {pct}%
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Remove ${att.filename}`}
                            onClick={() => {
                              if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
                              setAttachments((prev) =>
                                prev.filter((x) => x.localId !== att.localId)
                              );
                              if (att.uploaded?.filename) {
                                const delUrl =
                                  itemId === "__workspace__"
                                    ? `/api/workspaces/${encodeURIComponent(workspace)}/attachments/${encodeURIComponent(att.uploaded.filename)}`
                                    : `/api/work-items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(att.uploaded.filename)}?workspace=${encodeURIComponent(workspace)}`;
                                void fetch(delUrl, { method: "DELETE" });
                              }
                            }}
                            className={cx(
                              "absolute right-1 top-1 z-20 flex size-4 items-center justify-center rounded-full cursor-pointer transition-colors",
                              att.previewUrl
                                ? "bg-text-primary/65 text-background-primary-default hover:bg-text-primary"
                                : "bg-background-tertiary-default text-text-secondary hover:bg-background-tertiary-hover hover:text-text-primary"
                            )}
                          >
                            <RiCloseLine aria-hidden className="size-3" />
                          </button>
                        )}

                        {att.error && (
                          <span
                            className="absolute bottom-1 right-1 z-20 flex size-4 items-center justify-center rounded-full bg-text-error-primary text-caption-2-semibold text-background-primary-default"
                            title={att.error}
                          >
                            !
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="relative">
                <MentionEditor
                  ref={mentionEditorRef}
                  initialSegments={draftSegments}
                  disabled={!sessionId}
                  onChange={handleEditorChange}
                  onMentionQuery={setMentionQuery}
                  onSubmit={() => submitMessage()}
                  onPasteFiles={handlePasteFiles}
                  placeholder={
                    connected
                      ? canChooseDelivery ? "Queue a follow-up or steer…" : "Hi, what do you need today?"
                      : disconnectedPlaceholder
                  }
                />
                <MentionPopup
                  workspace={workspace}
                  query={mentionQuery}
                  onClose={() => setMentionQuery(null)}
                  onSelect={(item) => {
                    mentionEditorRef.current?.insertMention(item);
                    setMentionQuery(null);
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*,.pdf,.md,.txt,.json,.log,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      if (files.length > 0) void uploadFiles(files);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="small"
                    iconOnly
                    leadingIcon={RiAddLine}
                    aria-label="Attach image or file"
                    title="Attach image or file"
                    className="size-8 rounded-full border-transparent bg-background-secondary-default shadow-none hover:bg-background-secondary-hover"
                    onClick={() => fileInputRef.current?.click()}
                  />
                  <Select
                    aria-label="Approval mode"
                    size="sm"
                    selectedKey={approvalLevel}
                    onSelectionChange={(key) => {
                      if (key) onChangeApprovalLevel(String(key) as ChatApprovalLevel);
                    }}
                    triggerClassName="rounded-full border-transparent bg-transparent px-2.5 py-1 text-caption-1-medium text-text-secondary shadow-none hover:border-transparent hover:bg-background-secondary-default [&>svg]:hidden"
                    renderValue={({ selectedText }) => (
                      <span className="inline-flex items-center gap-1.5">
                        <RiShieldCheckLine aria-hidden className="size-4 text-foreground-icon-secondary" />
                        <span>{selectedText || "Auto"}</span>
                      </span>
                    )}
                  >
                    <SelectItem id="ask" textValue="Ask">
                      Ask approvals
                    </SelectItem>
                    <SelectItem id="auto_edits" textValue="Auto-edits">
                      Auto-edits
                    </SelectItem>
                    <SelectItem id="auto" textValue="Auto">
                      Auto
                    </SelectItem>
                  </Select>
                </div>

                <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
                  {currentRunner && onChangeRunner && (
                    <AgentSelector
                      currentRunner={currentRunner}
                      availableRunners={availableRunners}
                      onChangeRunner={onChangeRunner}
                      disabled={!connected || Boolean(readOnly)}
                    />
                  )}
                  <ModelSelector
                    currentModel={currentModel}
                    availableModels={availableModels}
                    thinkingLevel={thinkingLevel}
                    onChangeModel={onChangeModel}
                    onChangeThinkingLevel={onChangeThinkingLevel}
                    triggerClassName="max-w-[min(100%,var(--spacing)*52)]"
                  />

                  <div className="flex shrink-0 items-center gap-1.5">
                    {activeTurn && (
                      <Button
                        variant="secondary"
                        size="small"
                        iconOnly
                        leadingIcon={RiStopFill}
                        aria-label="Stop response"
                        title="Stop response"
                        className="size-8 rounded-full"
                        onClick={onInterrupt}
                      />
                    )}
                    <Button
                      variant="secondary"
                      size="small"
                      iconOnly
                      leadingIcon={RiMicLine}
                      aria-label={listening ? "Stop voice input" : "Voice input"}
                      title={
                        !speechSupported
                          ? "Voice input is not supported in this browser"
                          : listening
                            ? "Stop voice input"
                            : "Voice input"
                      }
                      disabled={!speechSupported || !connected}
                      className={cx(
                        "size-8 rounded-full border-separator-border bg-background-primary-default shadow-xs",
                        listening && "border-accent-500 bg-accent-50 text-accent-600"
                      )}
                      onClick={toggleVoiceInput}
                    />
                    {canChooseDelivery ? (
                      <>
                        <Button
                          variant="secondary"
                          size="small"
                          title="Redirect after the next tool step"
                          disabled={!canSend}
                          onClick={() => submitMessage("steer")}
                        >
                          Steer
                        </Button>
                        <Button
                          variant="primary"
                          size="small"
                          title="Send after the current turn finishes (Enter)"
                          disabled={!canSend}
                          onClick={() => submitMessage()}
                        >
                          Queue
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="primary"
                        size="small"
                        iconOnly
                        leadingIcon={RiArrowUpLine}
                        aria-label="Send message"
                        className="size-8 rounded-full"
                        disabled={!canSend}
                        onClick={() => submitMessage()}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>
          </ComposerLoader>
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.alt}
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-200 flex items-center justify-center bg-black/80 p-6"
        >
          <button
            type="button"
            aria-label="Close image preview"
            onClick={() => setLightbox(null)}
            className="absolute right-4 top-4 flex size-9 items-center justify-center rounded-full bg-background-primary-default text-text-primary cursor-pointer"
          >
            <RiCloseLine aria-hidden className="size-5" />
          </button>
          <img
            src={lightbox.url}
            alt={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain shadow-lg"
          />
        </div>
      )}
    </div>
  );
}
