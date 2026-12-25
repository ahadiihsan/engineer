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
  RiToolsLine,
  RiVideoLine,
} from "@remixicon/react";
import { Button as AriaButton, ListBox, ListBoxItem, Popover as AriaPopover, Select as AriaSelect, SelectValue } from "react-aria-components";
import { ComposerLoader } from "../chat/ComposerLoader";
import { Thinking } from "../chat/Thinking";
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
import { Button, IconButton } from "@/ds/Button";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { floatBox, floatRow, focusRing, popMotion, stateMotion } from "@/ds/styles";

/** The upload answer leaves out where the file is on disk. */
type UploadedAttachment = Omit<ChatAttachmentRef, "path">;

export interface ComposerAttachmentItem {
  localId: string;
  filename: string;
  previewUrl?: string;
  uploading: boolean;
  progress?: number;
  error?: string;
  uploaded?: UploadedAttachment;
}

export interface AgentChatSuggestion {
  label: string;
  prompt: string;
}

export interface AgentChatViewProps {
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

const APPROVAL_LEVELS: readonly { id: ChatApprovalLevel; short: string; label: string }[] = [
  { id: "ask", short: "Ask", label: "Ask approvals" },
  { id: "auto_edits", short: "Auto-edits", label: "Auto-edits" },
  { id: "auto", short: "Auto", label: "Auto" },
];

/** How much the agent may do without asking. A quiet pill in the composer: the short name on it, the full one in the list. */
function ApprovalLevelPicker({ value, onChange }: { value: ChatApprovalLevel; onChange: (level: ChatApprovalLevel) => void }) {
  return (
    <AriaSelect
      aria-label="Approval mode"
      value={value}
      onChange={(key) => {
        const picked = APPROVAL_LEVELS.find(({ id }) => id === key);
        if (picked) onChange(picked.id);
      }}
    >
      <AriaButton
        className={cx(
          "flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-caption text-ink-soft data-hovered:bg-ground data-hovered:text-ink data-pressed:bg-ink/6",
          stateMotion,
          focusRing,
        )}
      >
        <RiShieldCheckLine aria-hidden className="size-4 shrink-0" />
        <SelectValue>{({ selectedText }) => selectedText || "Auto"}</SelectValue>
      </AriaButton>
      <AriaPopover placement="top start" offset={6} className={cx("flex min-w-44 flex-col p-1.5 font-sans", floatBox, popMotion)}>
        <ListBox items={APPROVAL_LEVELS} className="flex flex-col gap-0.5 outline-none">
          {(level) => (
            <ListBoxItem
              id={level.id}
              textValue={level.short}
              className={cx("group flex items-center gap-2.5 px-2.5 py-2 text-compact text-ink data-selected:font-medium", floatRow)}
            >
              <span className="min-w-0 flex-1">{level.label}</span>
              <RiCheckLine aria-hidden className="invisible size-4 shrink-0 group-data-selected:visible" />
            </ListBoxItem>
          )}
        </ListBox>
      </AriaPopover>
    </AriaSelect>
  );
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
): Promise<UploadedAttachment> {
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
          resolve(JSON.parse(xhr.responseText) as UploadedAttachment);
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
        className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-start text-caption text-ink-soft transition-colors hover:text-ink cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        {isRunning && (
          <span
            aria-label="Running"
            className="size-1.5 shrink-0 rounded-full bg-ink motion-safe:animate-pulse"
          />
        )}
        <span className="shrink-0 text-ink-soft group-hover:text-ink">
          {name === "commandExecution" ? "Command" : name === "fileChange" ? "File changes" : name === "mcpToolCall" ? "Tool" : name}
        </span>
        {summary && (
          <span className="truncate font-mono text-micro font-normal text-ink-soft">
            {summary}
          </span>
        )}
        {isError && (
          <span className="shrink-0 text-micro font-semibold text-fail">
            failed
          </span>
        )}
        {open ? (
          <RiArrowDownSLine
            aria-hidden
            className="size-3.5 shrink-0 text-ink-soft group-hover:text-ink-soft"
          />
        ) : (
          <RiArrowRightSLine
            aria-hidden
            className="size-3.5 shrink-0 text-ink-soft group-hover:text-ink-soft"
          />
        )}
      </button>
      {open && (
        <div className="mt-1.5 flex flex-col gap-2 rounded-card border border-line bg-ground p-3">
          {input !== null && input !== undefined && (
            <div>
              <div className="mb-1 text-micro font-semibold text-ink-soft">Input</div>
              <pre className="max-h-40 overflow-auto rounded-control bg-surface p-2 font-mono text-micro text-ink-soft whitespace-pre-wrap wrap-anywhere">
                {typeof input === "string" ? input : JSON.stringify(input, null, 2)}
              </pre>
            </div>
          )}
          {!result && progress && <ActivityOutput text={progress} />}
          {result && (
            <div>
              <div className="mb-1 text-micro font-semibold text-ink-soft">Output</div>
              <pre className="max-h-56 overflow-auto rounded-control bg-surface p-2 font-mono text-micro text-ink whitespace-pre-wrap wrap-anywhere">
                {result.output || "(empty output)"}
              </pre>
              {result.images && result.images.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {result.images.map((img) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => onPreviewImage(img.url, img.filename)}
                      className="size-16 overflow-hidden rounded-control border border-line cursor-pointer hover:border-ink"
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
        className="group inline-flex items-center gap-1 rounded-md py-0.5 text-start text-caption text-ink-soft transition-colors hover:text-ink-soft cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        <span>Thought process</span>
        {open ? (
          <RiArrowDownSLine aria-hidden className="size-3.5 text-ink-soft" />
        ) : (
          <RiArrowRightSLine aria-hidden className="size-3.5 text-ink-soft" />
        )}
      </button>
      {open && (
        <div className="mt-1.5 border-s-2 border-line ps-3 text-caption font-normal text-ink-soft whitespace-pre-wrap wrap-anywhere">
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
  isLive,
  toolResultsById,
  toolProgress,
  onPreviewImage,
}: {
  items: WorkStepItem[];
  durationSeconds: number | null;
  toolCount: number;
  failedCount: number;
  isLive: boolean;
  toolResultsById: Map<string, Extract<ChatBlock, { type: "tool_result" }>>;
  toolProgress: Map<string, string>;
  onPreviewImage: (url: string, alt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const Icon = toolCount > 0 ? RiToolsLine : RiSparklingLine;
  const label = formatWorkGroupLabel({ durationSeconds, toolCount, isLive });

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-1 text-start text-caption text-ink-soft transition-colors hover:text-ink cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        <Icon aria-hidden className="size-4 shrink-0" />
        {isLive ? (
          <Thinking label={label} showTimer className="min-w-0 text-caption text-inherit" />
        ) : (
          <span>{label}</span>
        )}
        {failedCount > 0 && (
          <span className="shrink-0 text-micro font-semibold text-fail">
            · {failedCount} failed
          </span>
        )}
        {open ? (
          <RiArrowDownSLine
            aria-hidden
            className="size-4 shrink-0"
          />
        ) : (
          <RiArrowRightSLine
            aria-hidden
            className="size-4 shrink-0"
          />
        )}
      </button>
      {open && (
        <div className="mt-1.5 ms-2 flex min-w-0 flex-col gap-1.5 border-s border-line ps-3">
          {items.map((item) => {
            const { block } = item;
            if (block.type === "reasoning") {
              return <ReasoningBlock key={item.key} text={block.text} />;
            }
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
    <div className="flex max-w-[72%] flex-col items-end gap-1 motion-safe:animate-rise-in">
      <div className="w-full rounded-panel rounded-ee-md bg-ink/6 px-3.5 py-2.5 text-compact font-normal leading-relaxed text-ink inset-ring inset-ring-ink/6">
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
                    className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-ink/6 px-1.5 py-px align-baseline text-caption text-ink"
                  >
                    <span aria-hidden className="shrink-0 text-ink-soft">@</span>
                    <Icon aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
                    <span className="truncate">
                      {seg.kind === "gh-issue" ? (
                        <>
                          <span className="text-ink-soft">gh-issue </span>
                          {seg.target}/{seg.path}
                        </>
                      ) : (
                        <>
                          <span className="text-ink-soft">{seg.target}/</span>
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
            className="mt-1.5 rounded text-caption text-ink-soft hover:text-ink cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ink"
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
      <div className="rounded-panel border border-ink/30 bg-surface p-3.5 shadow-rest flex flex-col gap-3">
        <div className="flex items-center gap-2 text-caption font-semibold text-ink">
          <RiShieldCheckLine aria-hidden className="size-4 text-ink" />
          <span>Agent question</span>
        </div>
        {approval.questions.map((q) => {
          const key = q.id || q.question;
          const current = selectedAnswers[key] ?? [];
          return (
            <div key={q.id || q.question} className="flex flex-col gap-1.5">
              {q.header && (
                <div className="text-micro font-semibold uppercase tracking-wide text-ink-soft">
                  {q.header}
                </div>
              )}
              <div className="text-label text-ink">{q.question}</div>
              {q.options.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((opt) => {
                    const chosen = current.includes(opt.label);
                    return (
                      <Button
                        key={opt.label}
                        variant={chosen ? "primary" : "secondary"}
                        size="small"
                        tip={opt.description || undefined}
                        onPress={() =>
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
                  className="rounded-control border border-line-strong bg-ground px-3 py-1.5 text-body text-ink outline-none focus:border-ink"
                />
              )}
            </div>
          );
        })}
        <div className="flex justify-end gap-2">
          <Button
            variant="quiet"
            size="small"
            onPress={() => onAnswer(approval.request_id, "deny")}
          >
            Dismiss
          </Button>
          <Button
            variant="primary"
            size="small"
            icon={RiCheckLine}
            onPress={() => onAnswer(approval.request_id, "allow_once", buildAnswerPayload())}
          >
            Submit answer
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-panel border border-line bg-ink/6 p-3.5 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-caption font-semibold text-ink">
          <RiShieldCheckLine aria-hidden className="size-4 shrink-0" />
          <span>Permission requested: {approval.tool_name}</span>
        </span>
      </div>
      <div className="rounded-control bg-surface/80 px-3 py-2 font-mono text-micro text-ink whitespace-pre-wrap wrap-anywhere">
        {approval.summary}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          size="small"
          onPress={() => onAnswer(approval.request_id, "deny")}
        >
          Deny
        </Button>
        <Button
          variant="primary"
          size="small"
          icon={RiCheckLine}
          onPress={() => onAnswer(approval.request_id, "allow_once")}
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
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
      onDragOver={(e) => {
        if (readOnly) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-panel border-2 border-dashed border-ink bg-ink/3 text-label text-ink">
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
              <div className="relative isolate my-auto flex flex-col items-center gap-3 py-16 text-center text-body text-ink-soft motion-safe:animate-rise-in">
                <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
                <span className="inline-flex size-11 items-center justify-center rounded-card border border-line bg-surface text-ink-soft shadow-rest">
                  <RiImageLine aria-hidden className="size-5" />
                </span>
                <span className="max-w-xs text-pretty">Send a message or paste/drop an image to start collaborating.</span>
                {!readOnly && suggestions && suggestions.length > 0 && (
                  <div className="mt-2 flex flex-wrap justify-center gap-2">
                    {suggestions.map((suggestion) => (
                      <Button
                        key={suggestion.label}
                        variant="secondary"
                        size="small"
                        icon={RiSparklingLine}
                        isDisabled={!connected || uploadingAny}
                        onPress={() => sendSuggestion(suggestion.prompt)}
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
                      isLive={entry.isLive}
                      toolResultsById={toolResultsById}
                      toolProgress={toolProgress}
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
                      <span className="h-px flex-1 bg-line" />
                      <span className="shrink-0 text-micro text-ink-soft">
                        {systemText}
                      </span>
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  );
                }
                return (
                  <div
                    key={msg.id}
                    className={cx(
                      spacingClass,
                      "flex items-start gap-2 rounded-card border border-line bg-ground px-3 py-2 text-caption font-normal text-fail"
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
                      <Tag tone={delivery.mode === "steer" ? "outline" : "soft"}>
                        {delivery.mode === "steer" ? "Steering prompt" : "Queued follow-up"}
                      </Tag>
                    )}
                    {images.length > 0 && (
                      <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
                        {images.map(({ attachment }) =>
                          attachment.is_image ? (
                            <button
                              key={attachment.id}
                              type="button"
                              onClick={() => setLightbox({ url: attachment.url, alt: attachment.filename })}
                              className="size-16 overflow-hidden rounded-card border border-line cursor-pointer hover:border-ink"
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
                              className="inline-flex items-center gap-1.5 rounded-control border border-line bg-ground px-2.5 py-1.5 text-caption text-ink hover:border-ink/45"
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
                        return <div className="whitespace-pre-wrap wrap-anywhere text-body text-ink-soft">{block.text}</div>;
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
                        <div className="chat-prose min-w-0 text-ink">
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
                          className="size-24 overflow-hidden rounded-card border border-line cursor-pointer hover:border-ink"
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
                  <div className={cx("chat-prose min-w-0 text-ink", liveThinking && "mt-1.5")}>
                    <RichMarkdown
                      content={liveText}
                      theme={theme}
                      onOpenLocalFile={onOpenLocalFile}
                      citations={liveCitations}
                      onOpenCitation={onOpenCitation}
                    />
                  </div>
                ) : !hasLiveWorkGroup ? (
                  <Thinking label="Working" showTimer />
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
        <ScrollFade progress={fade.progress} />
      </div>

      {/* Queued prompts */}
      {orderedQueuedPrompts.length > 0 && (
        <div className="shrink-0 px-5 pt-2">
          <div className="mx-auto w-full max-w-3xl">
            <section
              aria-label="Queued prompts"
              className="flex flex-col gap-1.5 rounded-panel border border-line bg-ground px-3.5 py-2.5"
            >
              <div className="flex items-center gap-1.5 text-micro font-semibold text-ink-soft">
                <span>Queued prompts</span>
                <span className="rounded-full bg-ink/6 px-1.5 tabular-nums text-ink-soft">
                  {orderedQueuedPrompts.length}
                </span>
              </div>
              <ol className="flex flex-col gap-1.5">
                {orderedQueuedPrompts.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start gap-2 rounded-card border border-line bg-surface px-2.5 py-1.5"
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-ink/6 text-micro font-semibold tabular-nums text-ink-soft"
                    >
                      {item.order}
                    </span>
                    <div className="min-w-0 flex-1">
                      {item.mode && (
                        <span className="text-micro text-ink-soft">
                          {item.mode === "steer" ? "After next tool step" : "After current turn"}
                        </span>
                      )}
                      <p className="line-clamp-2 text-caption text-ink">
                        {item.text}
                      </p>
                      {item.attachments.length > 0 && (
                        <span className="mt-0.5 inline-flex max-w-full items-center gap-1 text-micro font-normal text-ink-soft">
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
                        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft outline-none transition-colors hover:bg-ink/6 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink"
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
        <div className="shrink-0 bg-surface px-5 pb-3.5 pt-1.5">
          <div className="mx-auto w-full max-w-3xl">
          {/* Context bar tucked behind the composer card */}
          <div className="mx-4 flex items-center justify-between gap-3 rounded-t-2xl border border-b-0 border-line bg-ground px-3.5 pt-1.5 pb-3.5 -mb-2.5 text-caption text-ink-soft">
            <div className="flex min-w-0 items-center gap-3">
              {branchControl ?? (branch && (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <RiGitBranchLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
                  <span className="truncate">{branch}</span>
                </span>
              ))}
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <RiFolderLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
                <span className="truncate">{workspace}</span>
              </span>
              {resourcesControl}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {typeof contextPercent === "number" && (
                <span className="inline-flex shrink-0 items-center gap-1.5 tabular-nums text-ink-soft">
                  <svg className="size-3.5 -rotate-90" viewBox="0 0 16 16" aria-hidden>
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className="text-line-strong"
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
                      className="text-ink-soft"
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
            isActive={activeTurn}
            className="relative z-10 w-full rounded-[22px] shadow-lift transition-shadow duration-200 ease-out focus-within:shadow-[var(--shadow-halo),var(--shadow-lift)]"
          >
            <div className="flex w-full flex-col gap-2.5 rounded-[22px] border border-line-strong bg-transparent px-3.5 pt-3 pb-2.5 transition-[border-color] duration-200 ease-out focus-within:border-ink/45">
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att) => {
                    const FileIcon = attachmentIcon(att.filename);
                    const pct = Math.max(0, Math.min(100, att.progress ?? 0));
                    return (
                      <div
                        key={att.localId}
                        className={cx(
                          "group relative flex size-14 shrink-0 flex-col justify-between overflow-hidden rounded-card border bg-surface",
                          att.error ? "border-fail" : "border-line"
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
                              className="text-ink transition-[stroke-dasharray] duration-200 ease-out"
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
                              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-ground text-ink-soft">
                                <FileIcon aria-hidden className="size-3.5" />
                              </span>
                            </div>
                            <span className="truncate text-micro text-ink-soft">
                              {att.filename}
                            </span>
                          </div>
                        )}

                        {att.uploading ? (
                          <span className="absolute right-1 top-1 z-20 rounded bg-surface/90 px-1 text-micro font-semibold tabular-nums text-ink">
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
                                ? "bg-ink/65 text-surface hover:bg-ink"
                                : "bg-ink/6 text-ink-soft hover:bg-ink/10 hover:text-ink"
                            )}
                          >
                            <RiCloseLine aria-hidden className="size-3" />
                          </button>
                        )}

                        {att.error && (
                          <span
                            className="absolute bottom-1 right-1 z-20 flex size-4 items-center justify-center rounded-full bg-fail text-micro font-semibold text-surface"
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
                  <IconButton
                    variant="secondary"
                    size="small"
                    icon={RiAddLine}
                    label="Attach image or file"
                    className="size-8 rounded-full border-transparent bg-ink/6 shadow-none data-hovered:border-transparent data-hovered:bg-ink/10 data-pressed:bg-ink/14"
                    onPress={() => fileInputRef.current?.click()}
                  />
                  <ApprovalLevelPicker value={approvalLevel} onChange={onChangeApprovalLevel} />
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
                      <IconButton
                        variant="secondary"
                        size="small"
                        icon={RiStopFill}
                        label="Stop response"
                        className="size-8 rounded-full"
                        onPress={onInterrupt}
                      />
                    )}
                    <IconButton
                      variant="secondary"
                      size="small"
                      icon={RiMicLine}
                      label={
                        !speechSupported
                          ? "Voice input is not supported in this browser"
                          : listening
                            ? "Stop voice input"
                            : "Voice input"
                      }
                      isDisabled={!speechSupported || !connected}
                      className={cx(
                        "size-8 rounded-full border-transparent bg-transparent shadow-none data-hovered:border-transparent data-hovered:bg-ink/6",
                        listening && "border-ink bg-ink text-surface data-hovered:border-ink data-hovered:bg-ink data-pressed:border-ink data-pressed:bg-ink motion-safe:animate-pulse"
                      )}
                      onPress={toggleVoiceInput}
                    />
                    {canChooseDelivery ? (
                      <>
                        <Button
                          variant="secondary"
                          size="small"
                          tip="Redirect after the next tool step"
                          isDisabled={!canSend}
                          onPress={() => submitMessage("steer")}
                        >
                          Steer
                        </Button>
                        <Button
                          variant="primary"
                          size="small"
                          tip="Send after the current turn finishes (Enter)"
                          isDisabled={!canSend}
                          onPress={() => submitMessage()}
                        >
                          Queue
                        </Button>
                      </>
                    ) : (
                      <IconButton
                        variant="primary"
                        size="small"
                        icon={RiArrowUpLine}
                        label="Send message"
                        className="size-8 rounded-full"
                        isDisabled={!canSend}
                        onPress={() => submitMessage()}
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
          className="fixed inset-0 z-200 flex items-center justify-center bg-(--scrim-deep) p-6"
        >
          <button
            type="button"
            aria-label="Close image preview"
            onClick={() => setLightbox(null)}
            className="absolute right-4 top-4 flex size-9 items-center justify-center rounded-full bg-surface text-ink cursor-pointer"
          >
            <RiCloseLine aria-hidden className="size-5" />
          </button>
          <img
            src={lightbox.url}
            alt={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] max-w-[92vw] rounded-card object-contain shadow-float"
          />
        </div>
      )}
    </div>
  );
}
